/**
 * The to-do list on the right of the full screen. It is the user's own iCloud
 * note, read and edited by the desktop app (desktop/notes.js); nothing is kept
 * here. Ticking a line takes it out of the note a few seconds later, so a slip
 * of the mouse can be taken back.
 */

export interface TodoItem { text: string; done: boolean; }
export interface TodoReply { items?: TodoItem[]; error?: string; }
type Ask = (action: string, text?: string) => Promise<TodoReply>;

const UNDO_MS = 4000;
const REFRESH_MS = 60_000;
const SAY: Record<string, string> = {
  signed_out: "메모 창(Ctrl+Alt+M)에서 iCloud에 로그인해 주세요.",
  no_note: "iCloud 메모에서 'to do list'를 찾지 못했어요.",
  unreachable: "iCloud에 연결하지 못했어요.",
  no_item: "그 할 일은 목록에 없어요.",
  edit_failed: "메모를 고치지 못해서 원래대로 뒀어요.",
  edit_unclear: "메모가 이상하게 고쳐졌을 수 있어요. 확인해 주세요.",
};

export function createTodo(panel: HTMLElement, ask: Ask, shown: () => boolean) {
  const box = panel.querySelector<HTMLElement>("#todo-lines")!;
  const note = panel.querySelector<HTMLElement>("#todo-note")!;
  const count = panel.querySelector<HTMLElement>("#todo-count")!;
  const leaving = new Map<string, number>();
  let items: TodoItem[] = [];
  let timer: number | undefined;

  function say(text: string) { note.textContent = text; note.hidden = !text; }

  function render() {
    count.textContent = items.length ? String(items.length) : "";
    box.replaceChildren(...items.map((item) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "todo-row";
      row.classList.toggle("done", item.done || leaving.has(item.text));
      row.title = leaving.has(item.text) ? "누르면 되돌려요" : "누르면 끝낸 일로 지워요";
      row.textContent = item.text;
      row.addEventListener("click", () => toggle(item.text));
      return row;
    }));
  }

  function toggle(text: string) {
    const pending = leaving.get(text);
    if (pending !== undefined) { clearTimeout(pending); leaving.delete(text); }
    else leaving.set(text, window.setTimeout(() => run("done", text), UNDO_MS));
    render();
  }

  async function run(action: string, text = ""): Promise<TodoReply> {
    if (action !== "list") say("메모에 반영하는 중…");
    let reply: TodoReply;
    try { reply = await ask(action, text); } catch { reply = { error: "unreachable" }; }
    leaving.delete(text);
    if (reply.items) {
      items = reply.items;
      say(items.length ? "" : "할 일이 없어요.");
    } else say(SAY[reply.error ?? ""] ?? "메모를 읽지 못했어요.");
    panel.hidden = false;
    render();
    return reply;
  }

  async function refresh() {
    clearTimeout(timer);
    if (!shown()) return;                 // the mode switch starts it again
    if (!leaving.size) await run("list");
    clearTimeout(timer);
    timer = window.setTimeout(refresh, REFRESH_MS);
  }

  return { refresh, run };
}
