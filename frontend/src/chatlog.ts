/**
 * The conversation log in the bottom-left of the full screen: who said what,
 * and when. Kept in this page's own localStorage, so it survives a restart
 * and never leaves the machine.
 *
 * It renders whatever was said, so everything goes in as textContent.
 */

export type Speaker = "user" | "edith";
interface Entry { at: number; who: Speaker; text: string; }

const KEY = "edith.chatlog";
const KEEP = 300;

function load(): Entry[] {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "[]");
    if (!Array.isArray(saved)) return [];
    return saved.filter((e) => e && Number.isFinite(e.at) && typeof e.text === "string"
      && (e.who === "user" || e.who === "edith")).slice(-KEEP);
  } catch { return []; }
}

const pad = (n: number) => String(n).padStart(2, "0");

function stamp(at: number): string {
  const d = new Date(at);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString()
    ? time : `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${time}`;
}

export function createChatLog(box: HTMLElement, userName: () => string) {
  const entries = load();
  // The reply being spoken arrives a sentence at a time; they join one entry.
  let open: { utt: number; idx: number; body: HTMLElement } | null = null;

  function render(e: Entry): HTMLElement {
    const row = document.createElement("div");
    row.className = "chat-row";
    row.dataset.who = e.who;
    const head = document.createElement("div");
    head.className = "chat-head";
    const time = document.createElement("time");
    time.textContent = stamp(e.at);
    const who = document.createElement("span");
    who.textContent = e.who === "user" ? userName() : "EDITH";
    head.append(time, who);
    const body = document.createElement("div");
    body.className = "chat-body";
    body.textContent = e.text;
    row.append(head, body);
    box.append(row);
    return body;
  }

  // Follow the newest line, unless the user has scrolled up to read.
  function following(change: () => void) {
    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    change();
    if (atEnd) box.scrollTop = box.scrollHeight;
  }

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(entries)); } catch { /* full: keep showing */ }
  }

  function add(who: Speaker, text: string): HTMLElement {
    let body!: HTMLElement;
    following(() => {
      entries.push({ at: Date.now(), who, text });
      body = render(entries[entries.length - 1]);
      while (entries.length > KEEP) { entries.shift(); box.firstElementChild?.remove(); }
    });
    save();
    return body;
  }

  entries.forEach(render);

  return {
    user(text: string) {
      open = null;
      if (text.trim()) add("user", text.trim());
    },
    /** One sentence of a reply. A sentence sent again (a resume) is not logged twice. */
    edith(text: string, utt = -1, idx = -1) {
      text = text.trim();
      if (!text) return;
      if (open && open.utt === utt) {
        if (idx >= 0 && idx <= open.idx) return;
        const { body } = open;
        const last = entries[entries.length - 1];
        following(() => { last.text += ` ${text}`; body.textContent = last.text; });
        open.idx = idx;
        save();
        return;
      }
      open = { utt, idx, body: add("edith", text) };
    },
    /** Utterance numbers start again with every connection. */
    reconnected() { open = null; },
    /** The user's name arrives after the old entries are on screen. */
    renamed() {
      box.querySelectorAll('[data-who="user"] .chat-head span').forEach((s) => { s.textContent = userName(); });
    },
    toEnd() { box.scrollTop = box.scrollHeight; },
  };
}
