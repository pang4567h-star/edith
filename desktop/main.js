// EDITH desktop app: the voice page over the desktop, no browser needed.
//
// The EDITH server (port 8340) and the page server (port 5173) are started by
// scripts\start_edith.ps1, which then launches this. Speech recognition runs
// on the server (Whisper), so this window only needs the microphone and the
// speakers. Closing the window leaves EDITH running in the background;
// "EDITH Stop" ends it.
//
// Two modes share one transparent window. "overlay": a small always-on-top
// EDITH the user can drag anywhere; clicks beside the ring and its buttons
// fall through to whatever is behind. "full": fills the screen, paints its own
// backdrop, and adds the clock, PC load and weather panels.

const { app, BrowserWindow, Menu, Tray, globalShortcut, ipcMain, screen, session, shell } = require("electron");
const fs = require("fs");
const path = require("path");
const memo = require("./memo");
const notes = require("./notes");

const URL = process.env.EDITH_URL || "http://localhost:5173";
const ICON = path.join(__dirname, "..", "assets", "edith.ico");

// She speaks without being clicked first.
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.setAppUserModelId("EDITH.Desktop");

let win = null;
let tray = null;
let hidden = false;
let drag = null;
let gaming = false;
let visiting = false;    // full screen because EDITH was called: not a mode to remember
// Two of each place: where the user keeps things normally, and where they go
// on the second monitor while a game has the first.
let prefs = {
  mode: "overlay", memo: true,
  overlayPos: null, memoBounds: null,
  overlayGamePos: null, memoGameBounds: null,
};

const SMALL = { width: 320, height: 420 };
const MARGIN = 16;

const prefsFile = () => path.join(app.getPath("userData"), "overlay.json");

function loadPrefs() {
  try { prefs = { ...prefs, ...JSON.parse(fs.readFileSync(prefsFile(), "utf8")) }; } catch { /* first run */ }
  if (prefs.mode !== "full") prefs.mode = "overlay";
}

function savePrefs() {
  try { fs.writeFileSync(prefsFile(), JSON.stringify(visiting ? { ...prefs, mode: "overlay" } : prefs)); } catch { /* not worth stopping for */ }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => setHidden(false));

  app.whenReady().then(() => {
    // Microphone and webcam (and nothing else) for the EDITH page only.
    const local = (u) => /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(u || "");
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => {
      cb(permission === "media" && local(details.requestingUrl || wc.getURL()));
    });
    session.defaultSession.setPermissionCheckHandler((wc, permission, origin) => {
      return permission === "media" && local(origin + "/");
    });
    loadPrefs();
    registerIpc();
    createWindow();
    createTray();
    for (const [keys, run] of [
      ["Control+Alt+E", () => setHidden(!hidden)],
      ["Control+Alt+M", toggleMemo],
      ["Control+Alt+F", toggleMode],
      ["Control+Alt+H", () => tellPage("hands")],
      ["Control+Alt+R", () => tellPage("panels-reset")],
    ]) {
      if (!globalShortcut.register(keys, run)) console.warn(`${keys} is taken by another program`);
    }
    for (const ev of ["display-metrics-changed", "display-added", "display-removed"]) screen.on(ev, fit);
    setInterval(keepOnTop, 5000);
  });

  app.on("will-quit", () => globalShortcut.unregisterAll());
  app.on("window-all-closed", () => app.quit());
}

function registerIpc() {
  const fromPage = (e) => win && e.sender === win.webContents;
  ipcMain.on("page-ready", (e) => {
    if (!fromPage(e)) return;
    setGaming(false);                    // a reloaded page starts its watch afresh
    applyMode();
  });
  ipcMain.on("toggle-mode", (e) => { if (fromPage(e)) toggleMode(); });
  ipcMain.on("set-mode", (e, mode, visit) => { if (fromPage(e)) setMode(mode, visit); });
  ipcMain.on("toggle-memo", (e) => { if (fromPage(e)) toggleMemo(); });
  ipcMain.on("interactive", (e, on) => {
    if (fromPage(e) && prefs.mode === "overlay") clickThrough(!on);
  });
  ipcMain.on("gaming", (e, on) => { if (fromPage(e)) setGaming(!!on); });
  ipcMain.on("drag-start", (e) => { if (fromPage(e) && prefs.mode === "overlay") startDrag(); });
  ipcMain.on("drag-end", (e) => { if (fromPage(e)) endDrag(); });
  memo.registerBar(toggleMemo);
  ipcMain.handle("todo", async (e, action, text) => {
    if (!fromPage(e)) return { error: "refused" };
    try {
      const items = action === "add" ? await notes.add(text)
        : action === "done" ? await notes.remove(text) : await notes.list();
      return { items: items.map((i) => ({ text: i.text, done: i.done })) };
    } catch (err) { return { error: String(err && err.message).slice(0, 60) }; }
  });
}

function clickThrough(on) {
  // forward: the page still sees the pointer move, which is how it knows when
  // the pointer reaches one of its buttons.
  if (on) win.setIgnoreMouseEvents(true, { forward: true });
  else win.setIgnoreMouseEvents(false);
}

// Dragged by hand rather than with -webkit-app-region: a drag region swallows
// the mouse events the page needs to know when the pointer has left the ring.
// The monitor EDITH belongs on now: the main one, or another while a game is
// on it. With one monitor there is nowhere to go, so nothing moves.
function away() {
  if (!gaming) return null;
  const main = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().find((d) => d.id !== main) || null;
}

function home() { return away() || screen.getPrimaryDisplay(); }
function posKey() { return away() ? "overlayGamePos" : "overlayPos"; }
function memoKey() { return away() ? "memoGameBounds" : "memoBounds"; }

function setGaming(on) {
  if (gaming === on) return;
  endDrag();
  gaming = on;
  fit();
  memo.place(prefs[memoKey()], home());
}

function startDrag() {
  endDrag();
  const c = screen.getCursorScreenPoint();
  const [x, y] = win.getPosition();
  drag = setInterval(() => {
    const p = screen.getCursorScreenPoint();
    // Full bounds every time: setPosition alone grows the window on Windows
    // when the display is scaled.
    win.setBounds({ x: x + p.x - c.x, y: y + p.y - c.y, ...SMALL });
  }, 16);
}

function endDrag() {
  if (!drag) return;
  clearInterval(drag);
  drag = null;
  const [x, y] = win.getPosition();
  prefs[posKey()] = { x, y };
  fit();                                 // pulled back if it went off a screen
  savePrefs();
}

function corner(right, bottom, display) {
  const a = display.workArea;
  return {
    x: right ? a.x + a.width - SMALL.width - MARGIN : a.x + MARGIN,
    y: bottom ? a.y + a.height - SMALL.height - MARGIN : a.y + MARGIN,
  };
}

function moveTo(right, bottom) {
  if (!win) return;
  if (prefs.mode !== "overlay") toggleMode();
  prefs[posKey()] = corner(right, bottom, screen.getDisplayMatching(win.getBounds()));
  savePrefs();
  fit();
}

// The whole small window stays on whichever screen it is mostly on, so an
// unplugged monitor cannot take EDITH with it.
function fit() {
  if (!win || drag) return;
  if (prefs.mode === "full") {
    win.setBounds(home().workArea);
    return;
  }
  const saved = prefs[posKey()];
  const pos = saved && Number.isFinite(saved.x) && Number.isFinite(saved.y) ? saved : corner(true, true, home());
  const a = screen.getDisplayMatching({ ...pos, ...SMALL }).workArea;
  const clamp = (v, lo, hi) => Math.round(Math.max(lo, Math.min(hi, v)));
  win.setBounds({
    x: clamp(pos.x, a.x, a.x + a.width - SMALL.width),
    y: clamp(pos.y, a.y, a.y + a.height - SMALL.height),
    ...SMALL,
  });
}

// Something on Windows occasionally drops a window out of the topmost band
// without telling Electron, so say it again now and then.
function keepOnTop() {
  if (hidden || !win) return;
  if (prefs.mode === "overlay") win.setAlwaysOnTop(true);
  memo.keepOnTop();
}

function applyMode() {
  if (!win) return;
  endDrag();
  const overlay = prefs.mode === "overlay";
  win.setAlwaysOnTop(overlay);
  clickThrough(overlay);
  fit();
  win.webContents.send("mode", prefs.mode, visiting);
  syncMemo();
  refreshTray();
}

function syncMemo() {
  if (prefs.memo && !hidden) {
    memo.show(ICON, prefs[memoKey()], home(), (b) => { prefs[memoKey()] = b; savePrefs(); });
  } else {
    memo.hide();
  }
}

function toggleMode() {
  visiting = false;
  prefs.mode = prefs.mode === "overlay" ? "full" : "overlay";
  savePrefs();
  applyMode();
}

// The page's own switches: called by name, gone quiet, or out of the way of a
// PC task. `visit` marks a full screen that is only passing through.
function setMode(mode, visit) {
  if (!win) return;
  if (mode === "full") {
    if (gaming && !away()) return;       // one monitor, and a game has it
    if (prefs.mode === "full") {         // already open, perhaps behind something
      if (hidden) setHidden(false);
      win.setAlwaysOnTop(true);
      win.setAlwaysOnTop(false);
      return;
    }
  } else if (prefs.mode === "overlay") return;
  visiting = mode === "full" && !!visit;
  prefs.mode = mode;
  savePrefs();
  if (hidden && mode === "full") setHidden(false); else applyMode();
}

function toggleMemo() {
  // From a hidden EDITH the shortcut means "show me the memo", never "off".
  prefs.memo = hidden ? true : !prefs.memo;
  savePrefs();
  if (hidden) setHidden(false); else syncMemo();
  refreshTray();
}

function setHidden(on) {
  if (!win) return;
  hidden = on;
  if (on) win.hide(); else { win.showInactive(); applyMode(); }
  syncMemo();
  refreshTray();
}

function createTray() {
  tray = new Tray(ICON);
  tray.setToolTip("EDITH");
  tray.on("click", () => setHidden(!hidden));
  refreshTray();
}

function refreshTray() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: hidden ? "보이기 (Ctrl+Alt+E)" : "숨기기 (Ctrl+Alt+E)", click: () => setHidden(!hidden) },
    { label: "오버레이 모드 (Ctrl+Alt+F)", type: "checkbox", checked: prefs.mode === "overlay", click: toggleMode },
    { label: "오버레이 위치", submenu: [
      { label: "오른쪽 아래", click: () => moveTo(true, true) },
      { label: "오른쪽 위", click: () => moveTo(true, false) },
      { label: "왼쪽 아래", click: () => moveTo(false, true) },
      { label: "왼쪽 위", click: () => moveTo(false, false) },
    ] },
    { label: "메모 (Ctrl+Alt+M)", type: "checkbox", checked: prefs.memo, click: toggleMemo },
    { label: "손동작 켜기/끄기 (Ctrl+Alt+H)", click: () => tellPage("hands") },
    { label: "패널 제자리로 (Ctrl+Alt+R)", click: () => tellPage("panels-reset") },
    { type: "separator" },
    { label: "화면 닫기", click: () => app.quit() },
  ]));
}

// Shortcuts and menu items the page itself carries out.
function tellPage(command) {
  if (!win) return;
  if (hidden) setHidden(false);
  win.webContents.send("command", command);
}

function createWindow() {
  win = new BrowserWindow({
    ...screen.getPrimaryDisplay().workArea,
    title: "EDITH",
    icon: ICON,
    transparent: true,
    backgroundColor: "#00000000",
    frame: false,
    resizable: false,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,      // keep listening while hidden
    },
  });
  win.setMenu(null);
  win.once("ready-to-show", () => { if (!hidden) { win.showInactive(); applyMode(); } });

  // Links the page opens go to the user's normal browser, not into this window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });

  // The page server may still be starting: keep trying until it answers.
  let tries = 0;
  const load = () => win && win.loadURL(URL).catch(() => {});
  win.webContents.on("did-fail-load", (_e, code, _desc, failedUrl, isMain) => {
    if (!isMain || code === -3) return;          // -3: aborted by a newer load
    if (++tries <= 60) setTimeout(load, 2000);
  });
  win.webContents.on("did-finish-load", () => { tries = 0; });

  // F5 reload, F12 developer tools.
  win.webContents.on("before-input-event", (e, input) => {
    if (input.type !== "keyDown") return;
    if (input.key === "F5") { win.webContents.reload(); e.preventDefault(); }
    if (input.key === "F12") { win.webContents.openDevTools({ mode: "detach" }); e.preventDefault(); }
  });

  win.on("page-title-updated", (e) => e.preventDefault());
  // The memo panel must not keep the app alive on its own.
  win.on("closed", () => { clearInterval(drag); drag = null; win = null; notes.close(); app.quit(); });
  load();
}
