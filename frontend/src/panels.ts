/**
 * Where the user has put the full screen's panels, by hand or with the mouse.
 * Each moved panel keeps its top left corner as a share of the window, so it
 * survives a change of size and stays put when a neighbour grows or shrinks.
 */

const KEY = "edith.panels.at";
const IDS = ["hud-clock", "hud-load", "hud-net", "hud-weather", "hud-chat", "hud-todo", "hud-system", "hud-keys", "hud-caption"];
const REACH = 24;                    // px around a panel that still counts as on it
const SLACK = 4;                     // px the mouse may slip in a click
// These keep the mouse for themselves: buttons, typing, scrolling, copying.
const BUSY = "button, input, #chat-lines, #hud-cap-edith";

let spots: Record<string, [number, number]> = {};
try {
  const saved = JSON.parse(localStorage.getItem(KEY) || "{}");
  for (const id of IDS) {
    const s = saved?.[id];
    if (Array.isArray(s) && s.length === 2 && s.every(Number.isFinite)) spots[id] = [s[0], s[1]];
  }
} catch { /* a spoilt setting: every panel in its own place */ }

export interface Grab { panel: HTMLElement; to(x: number, y: number): void; done(): void; }

const overlay = () => document.documentElement.classList.contains("overlay");

/** Put a panel on its spot, or as near as the window allows. */
function place(panel: HTMLElement) {
  panel.style.translate = "";
  const spot = spots[panel.id];
  if (!spot || overlay() || !panel.offsetWidth) return;
  // The two columns are zoomed, and so is any distance given inside them.
  const column = panel.closest("#hud-left, #hud-right");
  const zoom = column ? Number(getComputedStyle(document.documentElement).getPropertyValue("--ui")) || 1 : 1;
  let own = panel.getBoundingClientRect();
  if (column) {
    // From the layout: the rectangle is off while the panel is unrolling.
    const c = column.getBoundingClientRect();
    own = new DOMRect(c.left + panel.offsetLeft * zoom, c.top + panel.offsetTop * zoom,
      panel.offsetWidth * zoom, panel.offsetHeight * zoom);
  }
  const keep = (at: number, size: number, room: number) => Math.max(0, Math.min(at, room - size));
  const x = keep(spot[0] * innerWidth, own.width, innerWidth) - own.left;
  const y = keep(spot[1] * innerHeight, own.height, innerHeight) - own.top;
  panel.style.translate = `${x / zoom}px ${y / zoom}px`;
}

export function placePanels() {
  for (const id of IDS) {
    const panel = document.getElementById(id);
    if (panel) place(panel);
  }
}

export function resetPanels() {
  spots = {};
  localStorage.removeItem(KEY);
  placePanels();
}

/** The panel under a point; the nearest middle wins where two overlap. */
export function panelAt(x: number, y: number): HTMLElement | null {
  let best: HTMLElement | null = null, least = Infinity;
  for (const id of IDS) {
    const panel = document.getElementById(id);
    const b = panel?.getBoundingClientRect();
    if (!panel || !b?.width || x < b.left - REACH || x > b.right + REACH || y < b.top - REACH || y > b.bottom + REACH) continue;
    const far = Math.hypot(x - (b.left + b.right) / 2, y - (b.top + b.bottom) / 2);
    if (far < least) { least = far; best = panel; }
  }
  return best;
}

export function movePanel(panel: HTMLElement, x0: number, y0: number): Grab {
  const from = panel.getBoundingClientRect();
  return {
    panel,
    to(x, y) {
      spots[panel.id] = [(from.left + x - x0) / innerWidth, (from.top + y - y0) / innerHeight];
      place(panel);
    },
    done() {
      // Where it ended up, not how far past the edge it was pulled.
      const b = panel.getBoundingClientRect();
      if (spots[panel.id] && b.width) spots[panel.id] = [b.left / innerWidth, b.top / innerHeight];
      localStorage.setItem(KEY, JSON.stringify(spots));
    },
  };
}

/** Let the mouse drag every panel, and keep moved ones on their spots. */
export function watchPanels() {
  const sizes = new ResizeObserver(placePanels);
  for (const id of IDS) {
    const panel = document.getElementById(id);
    if (!panel) continue;
    sizes.observe(panel);
    panel.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || overlay() || panel.classList.contains("held") || (e.target as Element).closest(BUSY)) return;
      const grab = movePanel(panel, e.clientX, e.clientY);
      let moved = false;
      panel.setPointerCapture(e.pointerId);
      const move = (m: PointerEvent) => {
        if (m.pointerId !== e.pointerId) return;
        if (!moved && Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < SLACK) return;
        if (!moved) { moved = true; panel.classList.add("held"); }
        grab.to(m.clientX, m.clientY);
      };
      const end = (m: PointerEvent) => {
        if (m.pointerId !== e.pointerId) return;
        panel.removeEventListener("pointermove", move);
        panel.removeEventListener("lostpointercapture", end);
        panel.classList.remove("held");
        if (moved) grab.done();
      };
      panel.addEventListener("pointermove", move);
      panel.addEventListener("lostpointercapture", end);      // also after a release or a cancel
    });
  }
}
