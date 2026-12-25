/**
 * The full screen's live panels: PC load, network, and the voice waveform.
 * Every figure comes from /api/system; a figure the PC cannot give hides its
 * row rather than showing a guess.
 */

export interface SystemLoad {
  available: boolean;
  cpu: number; ram: number; ram_used: number; ram_total: number;
  gpu?: { load: number; vram_used: number; vram_total: number; temp: number };
  net?: { down: number; up: number };
  disk?: { name: string; percent: number };
  processes?: number;
  engine?: { model: string; local: boolean; voice: string; stt: string };
}

const KEEP = 60;                 // readings a graph remembers: two minutes
const el = (id: string) => document.getElementById(id)!;
const colour = () => getComputedStyle(document.documentElement).getPropertyValue("--hud").trim() || "120, 225, 255";

function speed(bytes: number) {
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB/s`;
  return `${Math.round(bytes / 1024)} KB/s`;
}

/** Size a canvas to its box and return a context drawing in CSS pixels. */
function fit(canvas: HTMLCanvasElement) {
  const b = canvas.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(b.width * dpr), h = Math.round(b.height * dpr);
  if (!w || !h) return null;
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

function line(canvas: HTMLCanvasElement, sets: { values: number[]; rgb: string }[], top: number) {
  const c = fit(canvas);
  if (!c) return;
  const { ctx, w, h } = c, pad = h * 0.08;
  for (const { values, rgb } of sets) {
    if (values.length < 2) continue;
    const x = (i: number) => w - ((values.length - 1 - i) / (KEEP - 1)) * w;
    const y = (v: number) => h - pad - (Math.min(v, top) / top) * (h - pad * 2);
    ctx.beginPath();
    values.forEach((v, i) => (i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v))));
    ctx.strokeStyle = `rgba(${rgb}, 0.95)`;
    ctx.lineWidth = Math.max(1.5, h / 34);
    ctx.lineJoin = "round";
    ctx.stroke();
    ctx.lineTo(w, h); ctx.lineTo(x(0), h); ctx.closePath();
    ctx.fillStyle = `rgba(${rgb}, 0.14)`;
    ctx.fill();
  }
}

export function createGauges() {
  const cpu: number[] = [], down: number[] = [], up: number[] = [];
  const push = (list: number[], v: number) => { list.push(v); if (list.length > KEEP) list.shift(); };

  function meter(id: string, pct: number | undefined, text: string, warm = 75, high = 90) {
    const row = el(`m-${id}`);
    row.hidden = pct === undefined;
    if (pct === undefined) return;
    row.querySelector("b")!.textContent = text;
    row.style.setProperty("--pct", `${Math.max(0, Math.min(100, pct))}%`);
    row.dataset.level = pct >= high ? "high" : pct >= warm ? "warm" : "ok";
  }

  return {
    show(d: SystemLoad) {
      const gb = (n: number) => (n / 1024 ** 3).toFixed(1);
      push(cpu, d.cpu);
      el("cpu-value").textContent = `${Math.round(d.cpu)}%`;
      el("hud-procs").textContent = d.processes ? `${d.processes} PROC` : "";
      line(el("cpu-graph") as HTMLCanvasElement, [{ values: cpu, rgb: colour() }], 100);
      meter("ram", d.ram, `${gb(d.ram_used)} / ${gb(d.ram_total)} GB`);
      const g = d.gpu;
      meter("gpu", g?.load, `${Math.round(g?.load ?? 0)}%`, 101, 101);   // a busy GPU is no fault
      meter("vram", g && (g.vram_used / g.vram_total) * 100, g ? `${gb(g.vram_used)} / ${gb(g.vram_total)} GB` : "");
      meter("temp", g?.temp, `${Math.round(g?.temp ?? 0)}°C`, 75, 85);
      meter("disk", d.disk?.percent, `${Math.round(d.disk?.percent ?? 0)}%`, 80, 90);
      if (d.disk) el("m-disk").querySelector("span")!.textContent = `DISK ${d.disk.name}`;
      el("hud-net").hidden = !d.net;
      if (d.net) {
        push(down, d.net.down); push(up, d.net.up);
        el("net-down").textContent = `▼ ${speed(d.net.down)}`;
        el("net-up").textContent = `▲ ${speed(d.net.up)}`;
        line(el("net-graph") as HTMLCanvasElement,
          [{ values: down, rgb: "255, 170, 90" }, { values: up, rgb: "225, 240, 250" }],
          Math.max(64 * 1024, ...down, ...up));
      }
    },
  };
}

/** Bars that follow EDITH's voice while she speaks and the microphone otherwise. */
export function createVoiceStrip(canvas: HTMLCanvasElement, level: () => number, shown: () => boolean) {
  const bars = new Array<number>(56).fill(0);
  setInterval(() => {
    if (!shown() || document.hidden) return;
    bars.shift(); bars.push(Math.min(1, level()));
    const c = fit(canvas);
    if (!c) return;
    const { ctx, w, h } = c, step = w / bars.length;
    ctx.fillStyle = `rgba(${colour()}, 0.9)`;
    bars.forEach((v, i) => {
      const tall = Math.max(h * 0.03, v * h * 0.95);
      ctx.fillRect(i * step, (h - tall) / 2, Math.max(1, step * 0.5), tall);
    });
  }, 50);
}
