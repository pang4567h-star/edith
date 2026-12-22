// The user's "to do list" note in iCloud Notes: read it, add a line, take a
// finished line out.
//
// Apple has no Notes API. This opens icloud.com in a hidden window that shares
// the memo panel's session, so it works once the user has signed in there; it
// never sees a password. Reading asks iCloud for that one note's record, from
// inside Apple's own page. The editor is drawn on a canvas, so writing is
// keystrokes into the hidden window -- and since a misplaced keystroke could
// damage a note, every edit is read back and undone if the text is not exactly
// what it should be. No other note is opened or read.

const { BrowserWindow, session } = require("electron");
const zlib = require("zlib");

const NOTES_URL = "https://www.icloud.com/notes";
const TITLE = /^\s*(to\s*-?\s*do(\s*list)?|할\s*일(\s*목록)?)\s*$/i;
const MAX_LINE = 100;
const ZONE = { zoneName: "Notes" };

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ── the note's own format: gzipped protobuf ───────────────────────────────
// Only the wire types and fields needed: document(2) > note(3) > text(2) and
// attribute runs(5), whose paragraph style(2) carries a list style(1) and,
// for a checklist, whether it is ticked (5 > 2).
function decode(buf) {
  const out = {};
  let i = 0;
  const varint = () => {
    let r = 0n, s = 0n, c;
    do {
      if (i >= buf.length) throw new Error("note data ends early");
      c = buf[i++]; r |= BigInt(c & 127) << s; s += 7n;
    } while (c & 128);
    return Number(r);
  };
  while (i < buf.length) {
    const tag = varint(), field = Math.floor(tag / 8), wire = tag & 7;
    let v = 0;
    if (wire === 0) v = varint();
    else if (wire === 2) { const n = varint(); v = buf.subarray(i, i + n); i += n; }
    else if (wire === 5) i += 4;
    else if (wire === 1) i += 8;
    else throw new Error("unknown note data");
    (out[field] ??= []).push(v);
  }
  return out;
}

// -> { text, lines: [{ text, list, done }] }, one entry per line of the note.
function parseNote(base64) {
  const note = decode(decode(decode(zlib.unzipSync(Buffer.from(base64, "base64")))[2][0])[3][0]);
  const text = note[2] ? note[2][0].toString("utf8") : "";
  const style = [];                       // per UTF-16 unit, as the runs count
  for (const raw of note[5] || []) {
    const run = decode(raw);
    const para = run[2] ? decode(run[2][0]) : {};
    const mark = { list: (para[1]?.[0] ?? -1) >= 100, done: para[5] ? !!decode(para[5][0])[2]?.[0] : false };
    for (let n = run[1][0]; n > 0; n--) style.push(mark);
  }
  let at = 0;
  const lines = text.split("\n").map((t) => {
    const mark = style[at] || {};
    at += t.length + 1;
    return { text: t, list: !!mark.list, done: !!mark.done };
  });
  return { text, lines };
}

// The to-do items: the list lines, or every line under the title if the note
// has no list in it. `line` is the position in the note.
function itemsOf(note) {
  const all = note.lines.map((l, line) => ({ ...l, line })).slice(1)
    .filter((l) => l.text.replace(/\ufffc/g, "").trim());
  const listed = all.filter((l) => l.list);
  return (listed.length ? listed : all).map((l) => ({ line: l.line, text: l.text.trim(), done: l.done }));
}

// ── the hidden page ───────────────────────────────────────────────────────
let win = null;
let query = null;                         // { url } of the page's own request
let openedAt = 0;
let title = TITLE;

function open() {
  if (win) return;
  query = null;
  openedAt = Date.now();
  const ses = session.fromPartition("persist:icloud");
  // Wide, so one line of the note is one line on screen.
  win = new BrowserWindow({
    show: false, width: 2600, height: 1200, skipTaskbar: true,
    webPreferences: { session: ses, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  win.webContents.setAudioMuted(true);
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.on("closed", () => { win = null; query = null; });
  ses.webRequest.onBeforeRequest(
    { urls: ["https://*.icloud.com/database/1/com.apple.notes/production/private/records/query*"] },
    (d, cb) => {
      cb({});
      if (!win || d.webContentsId !== win.webContents.id || query) return;
      query = { url: d.url };
    });
  win.webContents.loadURL(NOTES_URL).catch(() => {});
}

function close() { if (win) win.destroy(); }

const app = () => win?.webContents.mainFrame.framesInSubtree.find((f) => /^https:\/\/www\.icloud\.com\/applications\/notes/.test(f.url));

async function ready() {
  open();
  for (let i = 0; i < 80; i++) {
    if (!win) break;
    const f = app();
    if (query && f && await f.executeJavaScript("document.querySelectorAll('.note-list-item-title').length").catch(() => 0)) return f;
    await wait(300);
  }
  close();
  throw new Error("signed_out");          // or iCloud is unreachable: the user looks at the memo panel either way
}

async function post(path, body) {
  const f = await ready();
  const url = query.url.replace("records/query", path);
  const r = await f.executeJavaScript(
    `fetch(${JSON.stringify(url)}, { method: "POST", credentials: "include", headers: { "Content-Type": "text/plain" }, body: ${JSON.stringify(JSON.stringify(body))} }).then((r) => r.ok ? r.json() : { status: r.status })`);
  if (r.status) { close(); throw new Error([401, 403, 421].includes(r.status) ? "signed_out" : "unreachable"); }
  return r;
}

const plain = (v) => { try { return Buffer.from(v || "", "base64").toString("utf8"); } catch { return ""; } };

let noteId = null;
async function findNote() {
  if (noteId) return noteId;
  // Pinned notes first, then by date; only titles are looked at.
  const recents = { recordType: "SearchIndexes", filterBy: [{
    comparator: "EQUALS", fieldName: "indexName", fieldValue: { value: "recents", type: "STRING" } }] };
  for (const kind of [{ recordType: "pinned" }, recents]) {
    const r = await post("records/query", {
      query: { ...kind, sortBy: [{ fieldName: "modTime", ascending: false }] },
      zoneID: ZONE, resultsLimit: 200, desiredKeys: ["TitleEncrypted", "Deleted"],
    });
    const hit = (r.records || []).find((n) => title.test(plain(n.fields?.TitleEncrypted?.value)) && !n.fields?.Deleted?.value);
    if (hit) return (noteId = hit.recordName);
  }
  throw new Error("no_note");
}

async function fetchNote() {
  const id = await findNote();
  const r = await post("records/lookup", { records: [{ recordName: id }], zoneID: ZONE });
  const f = r.records?.[0]?.fields;
  if (!f?.TextDataEncrypted || f.Deleted?.value) { noteId = null; throw new Error("no_note"); }
  return parseNote(f.TextDataEncrypted.value);
}

// ── editing ───────────────────────────────────────────────────────────────
function press(keyCode, modifiers = []) {
  const wc = win.webContents;
  wc.sendInputEvent({ type: "keyDown", keyCode, modifiers });
  if (keyCode === "Return") wc.sendInputEvent({ type: "char", keyCode, modifiers });
  wc.sendInputEvent({ type: "keyUp", keyCode, modifiers });
  return wait(60);
}

// The page's address names the note that is open. Nothing is ever typed unless
// it is the right one.
function shownNote() {
  const part = decodeURIComponent(win?.webContents.getURL().split("/note/")[1] || "").split(/[/?#]/)[0];
  return Buffer.from(part, "base64").toString("utf8").split("::").pop();
}

async function openNote() {
  const id = await findNote();
  const showing = () => shownNote() === id;
  // Click the list entries with its title until the address says it is open.
  for (let n = 0; n < 6 && !showing(); n++) {
    const f = await ready();
    const there = await f.executeJavaScript(`(() => {
      const re = new RegExp(${JSON.stringify(title.source)}, "i");
      const e = [...document.querySelectorAll(".note-list-item-title")].filter((x) => re.test(x.textContent))[${n}];
      if (!e) return false;
      const r = e.getBoundingClientRect();
      const o = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, clientX: r.x + 5, clientY: r.y + 5 };
      for (const [C, t] of [[PointerEvent, "pointerdown"], [MouseEvent, "mousedown"], [PointerEvent, "pointerup"], [MouseEvent, "mouseup"], [MouseEvent, "click"]])
        e.dispatchEvent(new C(t, { ...o, buttons: t.endsWith("down") ? 1 : 0 }));
      return true;
    })()`);
    if (!there) break;
    for (let i = 0; i < 10 && !showing(); i++) await wait(250);
  }
  if (!showing()) throw new Error("edit_failed");
  await wait(1500);                       // the body is drawn after the list
  const box = await app().executeJavaScript(`(() => {
    const c = [...document.querySelectorAll("canvas")].map((e) => e.getBoundingClientRect()).filter((b) => b.width > 400 && b.height > 300)[0];
    return c && { x: c.x + c.width / 2, y: c.y + c.height * 0.6 };
  })()`);
  if (!box) throw new Error("edit_failed");
  // Zoom is shared with the memo panel (same site); input is in unzoomed pixels.
  const zoom = win.webContents.getZoomFactor();
  box.x = Math.round(box.x * zoom);
  box.y = Math.round(box.y * zoom);
  win.webContents.focus();
  for (const type of ["mouseDown", "mouseUp"]) win.webContents.sendInputEvent({ type, ...box, button: "left", clickCount: 1 });
  await wait(300);
}

async function toLine(n) {
  await press("Up", ["meta"]);            // the editor keeps the Mac's keys, even here
  for (let i = 0; i < n; i++) await press("Down");
}

// Runs `keys`, then waits for iCloud to hold exactly `expected`.
async function edit(before, expected, keys) {
  if (before.lines.some((l) => l.text.length > 150)) throw new Error("edit_failed");   // may wrap
  // A page that has been sitting there may be behind the user's phone.
  if (Date.now() - openedAt > 60_000) close();
  await openNote();
  if ((await fetchNote()).text !== before.text) throw new Error("edit_failed");        // changed meanwhile
  if (shownNote() !== noteId) throw new Error("edit_failed");
  await keys();
  let last = before.text;
  for (let i = 0; i < 24; i++) {
    await wait(700);
    last = (await fetchNote()).text;
    if (last === expected) return;
    if (last !== before.text && i > 8) break;
  }
  for (let i = 0; i < 12; i++) {
    await press("Z", ["control"]);
    await wait(900);
    if ((await fetchNote()).text === before.text) break;
  }
  const restored = (await fetchNote()).text === before.text;
  close();
  throw new Error(restored ? "edit_failed" : "edit_unclear");
}

// One at a time: two edits would type over each other.
let queue = Promise.resolve();
function serial(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

// The page's session goes stale now and then: once more with a fresh one.
const list = () => serial(async () => {
  try { return itemsOf(await fetchNote()); }
  catch (e) {
    if (e.message !== "unreachable") throw e;
    return itemsOf(await fetchNote());
  }
});

const add = (raw) => serial(async () => {
  const text = String(raw || "").replace(/\s+/g, " ").trim().slice(0, MAX_LINE);
  if (!text) throw new Error("empty");
  const note = await fetchNote();
  const items = itemsOf(note);
  const after = items.length ? items[items.length - 1].line : 0;
  const lines = note.lines.map((l) => l.text);
  lines.splice(after + 1, 0, text);
  await edit(note, lines.join("\n"), async () => {
    await toLine(after);
    await press("End");
    await press("Return");
    await win.webContents.insertText(text);
  });
  return itemsOf(await fetchNote());
});

const remove = (text) => serial(async () => {
  const note = await fetchNote();
  const items = itemsOf(note);
  const bare = (t) => String(t || "").replace(/\s+/g, "").toLowerCase();
  // Its exact words, or the only line that contains them.
  const near = items.filter((i) => bare(text) && bare(i.text).includes(bare(text)));
  const item = items.find((i) => i.text === text) || (near.length === 1 ? near[0] : null);
  if (!item) throw new Error("no_item");
  const lines = note.lines.map((l) => l.text);
  const lastLine = item.line === lines.length - 1;
  lines.splice(item.line, 1);
  await edit(note, lines.join("\n"), async () => {
    await toLine(item.line);
    await press("Home");
    if (lastLine) {
      await press("End", ["shift"]);
      await press("Delete");
      await press("Backspace");
    } else {
      await press("Down", ["shift"]);
      await press("Delete");
    }
  });
  return itemsOf(await fetchNote());
});

module.exports = { list, add, remove, close, parseNote, itemsOf,
                   _test: { post, openNote, ready, shownNote, press, page: () => win, app, fetchNote, setTitle: (re) => { title = re; noteId = null; } } };
