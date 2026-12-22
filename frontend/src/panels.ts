/**
 * Where the user has put the full screen's panels. Each keeps an offset from
 * its own place, as a share of the window so it survives a change of size.
 */

const KEY = "edith.panels";
const IDS = ["hud-clock", "hud-load", "hud-weather", "hud-chat", "hud-todo", "hud-system"];
const REACH = 24;                    // px around a panel that still counts as on it

type Offsets = Record<string, [number, number]>;
let offsets: Offsets = {};
try {
  const saved = JSON.parse(localStorage.getItem(KEY) || "{}");
  for (const id of IDS) {
    const o = saved?.[id];
    if (Array.isArray(o) && o.length === 2 && o.every(Number.isFinite)) offsets[id] = [o[0], o[1]];
  }
} catch { /* a spoilt setting: every panel in its own place */ }

export interface Grab { panel: HTMLElement; to(x: number, y: number): void; done(): void; }

const zoom = () => Number(getComputedStyle(document.documentElement).getPropertyValue("--ui")) || 1;

function place(panel: HTMLElement) {
  const [x, y] = offsets[panel.id] ?? [0, 0];
  // The panels are zoomed, and so is any distance given to them.
  panel.style.translate = x || y ? `${(x * innerWidth) / zoom()}px ${(y * innerHeight) / zoom()}px` : "";
}

/** Keep it on the screen: `dx, dy` is what it has to move by, in px. */
function pullBack(panel: HTMLElement) {
  const b = panel.getBoundingClientRect();
  if (!b.width || !offsets[panel.id]) return;
  const dx = Math.max(0, -b.left) || Math.min(0, innerWidth - b.right);
  const dy = Math.max(0, -b.top) || Math.min(0, innerHeight - b.bottom);
  if (!dx && !dy) return;
  offsets[panel.id][0] += dx / innerWidth;
  offsets[panel.id][1] += dy / innerHeight;
  place(panel);
}

export function placePanels() {
  for (const id of IDS) {
    const panel = document.getElementById(id);
    if (panel) { place(panel); pullBack(panel); }
  }
}

export function resetPanels() {
  offsets = {};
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
  const [ox, oy] = offsets[panel.id] ?? [0, 0];
  return {
    panel,
    to(x, y) {
      offsets[panel.id] = [ox + (x - x0) / innerWidth, oy + (y - y0) / innerHeight];
      place(panel);
      pullBack(panel);
    },
    done() { localStorage.setItem(KEY, JSON.stringify(offsets)); },
  };
}
