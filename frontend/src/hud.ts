/**
 * EDITH — circular HUD visualization (2D canvas).
 *
 * A drop-in replacement for the particle orb: same `Orb` interface, plus a
 * microphone level. Concentric rotating rings around a glowing core with the
 * name in it; an inner ring of radial bars follows his voice while he speaks
 * and the microphone while he listens.
 */

import type { Orb, OrbState } from "./orb";

export interface Hud extends Orb {
  setMicLevel(level: number): void;
  /** Transparent and small, for the desktop overlay. */
  setOverlay(on: boolean): void;
  /** Let the desktop show through behind the full screen (desktop app only). */
  setSeeThrough(on: boolean): void;
  /** Four labels round the ring: upper left, upper right, lower left, lower right. */
  setCallouts(list: Callout[]): void;
  /** How loud her voice is right now, 0 to 1. */
  voiceLevel(): number;
}

export interface Callout { title: string; value: string; }

/** The ring on the full screen. The panels leave room for it. */
export const fullRadius = (w: number, h: number) => Math.min(h * 0.24, w * 0.135);
const WIDE = "'Orbitron', 'Bahnschrift', 'Noto Sans KR', sans-serif";

const STATE_WORD: Record<OrbState, string> = {
  idle: "STANDBY", listening: "LISTENING", thinking: "PROCESSING",
  speaking: "RESPONDING", compacting: "REBOOTING",
};

const PULSE_SEC = 1.1;      // a shockwave, from the core to the edge of the screen
const INTRO_SEC = 1.3;      // the rings assembling when the full screen opens

interface Palette { main: string; glow: string; dim: string; speed: number; }

const PALETTES: Record<OrbState, Palette> = {
  idle:       { main: "90, 170, 200",  glow: "60, 140, 180",  dim: "40, 90, 120",  speed: 0.35 },
  listening:  { main: "80, 220, 255",  glow: "40, 190, 255",  dim: "30, 110, 150", speed: 0.6 },
  thinking:   { main: "255, 196, 92",  glow: "255, 160, 60",  dim: "140, 100, 40", speed: 2.2 },
  speaking:   { main: "140, 240, 255", glow: "70, 220, 255",  dim: "40, 140, 180", speed: 1.0 },
  compacting: { main: "120, 140, 220", glow: "90, 100, 200",  dim: "50, 60, 120",  speed: 0.2 },
};

export function createHud(canvas: HTMLCanvasElement, label = "E.D.I.T.H", fullName = "EVEN DEAD, I'M THE HERO"): Hud {
  const ctx = canvas.getContext("2d")!;
  let destroyed = false;
  let state: OrbState = "idle";
  let analyser: AnalyserNode | null = null;
  let freq = new Uint8Array(0);
  let micLevel = 0;
  let W = 0, H = 0, dpr = 1;
  let overlay = false;
  let scale = 1;
  let lastDraw = 0;
  let seeThrough = false;
  let callouts: Callout[] = [];
  let loud = 0;
  let now = performance.now() / 1000;
  const pulses: { start: number; colour: string }[] = [];
  let introAt = now;
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");

  const easeOut = (x: number) => 1 - Math.pow(1 - Math.max(0, Math.min(1, x)), 3);

  // Letter-spaced by hand: canvas letterSpacing is not everywhere yet.
  function spaced(text: string, cx: number, y: number, gap: number,
                  colour?: (i: number) => string) {
    const widths = [...text].map((c) => ctx.measureText(c).width);
    let x = cx - (widths.reduce((s, w) => s + w, 0) + gap * (text.length - 1)) / 2;
    [...text].forEach((c, i) => {
      if (colour) ctx.fillStyle = colour(i);
      ctx.fillText(c, x + widths[i] / 2, y);
      x += widths[i] + gap;
    });
  }

  // Smoothed values so state changes glide instead of snapping.
  let rot = 0;
  let energy = 0;
  let pal = { ...PALETTES.idle };
  const bars = new Float32Array(96);

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    // The canvas's own box: the whole window normally, a corner of it in overlay.
    W = canvas.clientWidth; H = canvas.clientHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function rgba(c: string, a: number) { return `rgba(${c}, ${a})`; }

  function mix(a: string, b: string, t: number): string {
    const x = a.split(",").map(Number), y = b.split(",").map(Number);
    return x.map((v, i) => Math.round(v + (y[i] - v) * t)).join(", ");
  }

  function arc(cx: number, cy: number, r: number, a0: number, a1: number, color: string, w: number) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, a0, a1);
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.stroke();
  }

  function readAudio(): number {
    if (!analyser) return 0;
    if (freq.length !== analyser.frequencyBinCount) {
      freq = new Uint8Array(analyser.frequencyBinCount);
    }
    analyser.getByteFrequencyData(freq);
    let sum = 0;
    for (let i = 0; i < freq.length; i++) sum += freq[i];
    return sum / (freq.length * 255);
  }

  function draw(t: number) {
    now = t;
    // Palette and energy glide toward the current state.
    const target = PALETTES[state];
    pal.main = mix(pal.main, target.main, 0.06);
    pal.glow = mix(pal.glow, target.glow, 0.06);
    pal.dim = mix(pal.dim, target.dim, 0.06);
    pal.speed += (target.speed - pal.speed) * 0.05;

    const level = loud = readAudio();
    const voice = state === "speaking" ? level : 0;
    const mic = state === "listening" ? Math.min(1, micLevel * 12) : 0;
    const want = Math.max(voice * 3.2, mic, state === "thinking" ? 0.25 + 0.15 * Math.sin(t * 6) : 0);
    energy += (Math.min(1, want) - energy) * 0.15;
    rot += 0.004 * pal.speed;

    ctx.clearRect(0, 0, W, H);

    // Overlay: small while waiting, full size while there is something to say.
    const busy = state === "thinking" || state === "speaking";
    scale += ((overlay && !busy ? 0.6 : 1) - scale) * 0.12;
    const cx = W / 2, cy = H * (overlay ? 0.46 : 0.43);
    const R = (overlay ? Math.min(W, H) * 0.27 : fullRadius(W, H)) * scale;

    if (overlay) drawHalo(cx, cy, R * 1.7);
    else drawBackdrop();
    const intro = overlay || still.matches ? 1 : (t - introAt) / INTRO_SEC;
    if (!overlay) drawBrackets(easeOut(intro));
    drawPulses(cx, cy, R);
    drawRings(t, cx, cy, R * (0.35 + 0.65 * easeOut(intro)), easeOut(intro * 0.8));
    if (!overlay) drawCallouts(cx, cy, R, Math.max(0, Math.min(1, intro * 2 - 1)));
  }

  // A thin line from the ring out to what that part of EDITH runs on.
  function drawCallouts(cx: number, cy: number, R: number, shown: number) {
    if (!shown) return;
    const size = Math.max(8.5, R * 0.05);
    ctx.save();
    ctx.globalAlpha = shown;
    ctx.textBaseline = "alphabetic";
    ctx.shadowColor = "rgba(0, 8, 16, 0.9)";
    ctx.shadowBlur = 6;
    callouts.slice(0, 4).forEach((c, i) => {
      if (!c.value) return;
      const side = i % 2 ? 1 : -1, down = i < 2 ? -1 : 1;
      const x0 = cx + side * R * 1.3 * Math.cos(0.62), y0 = cy + down * R * 1.3 * Math.sin(0.62);
      const x1 = x0 + side * R * 0.16 * shown, y1 = y0 + down * R * 0.12 * shown;
      const x2 = x1 + side * R * 0.16 * shown;
      ctx.strokeStyle = rgba(pal.main, 0.8);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.lineTo(x2, y1);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x0, y0, 3, 0, Math.PI * 2);
      ctx.fillStyle = "rgb(240, 250, 255)";
      ctx.fill();
      ctx.textAlign = side < 0 ? "right" : "left";
      const tx = x2 + side * size * 0.8;
      ctx.font = `500 ${size * 0.85}px ${WIDE}`;
      ctx.fillStyle = rgba(pal.main, 0.9);
      ctx.fillText(c.title, tx, y1 - size * 0.3);
      ctx.font = `700 ${size}px ${WIDE}`;
      ctx.fillStyle = "rgb(240, 250, 255)";
      ctx.fillText(c.value, tx, y1 + size * 1.1);
    });
    ctx.restore();
  }

  // One shockwave per change of state, in the new state's colour.
  function drawPulses(cx: number, cy: number, R: number) {
    while (pulses.length && now - pulses[0].start > PULSE_SEC) pulses.shift();
    // In the overlay it dies out inside the halo; there is no more canvas.
    const reach = overlay ? R * 1.75 : Math.hypot(W, H) / 2;
    ctx.save();
    ctx.shadowBlur = 16;
    for (const p of pulses) {
      const x = Math.max(0, (now - p.start) / PULSE_SEC);
      const r = R * 0.45 + (reach - R * 0.45) * easeOut(x);
      const a = (1 - x) * (1 - x);
      ctx.shadowColor = rgba(p.colour, a);
      arc(cx, cy, r, 0, Math.PI * 2, rgba(p.colour, a * 0.9), 2.5);
      // A broken second ring turning just behind it.
      for (let i = 0; i < 4; i++) {
        const from = x * 1.5 + i * (Math.PI / 2);
        arc(cx, cy, r * 0.94, from, from + 0.7, rgba(p.colour, a * 0.5), 5);
      }
    }
    ctx.restore();
  }

  // Corner brackets that slide in from the middle of the screen.
  function drawBrackets(intro: number) {
    const inset = 6 + (1 - intro) * Math.min(W, H) * 0.25, len = 34;
    ctx.save();
    ctx.strokeStyle = rgba(pal.main, 0.7 * intro);
    ctx.shadowColor = rgba(pal.glow, 0.8);
    ctx.shadowBlur = 8;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (const [x, y, sx, sy] of [[inset, inset, 1, 1], [W - inset, inset, -1, 1],
                                  [inset, H - inset, 1, -1], [W - inset, H - inset, -1, -1]]) {
      ctx.moveTo(x + sx * len, y);
      ctx.lineTo(x, y);
      ctx.lineTo(x, y + sy * len);
    }
    ctx.stroke();
    ctx.restore();
  }

  // The radar: a wedge of light trailing round between the core and the rim.
  function drawSweep(cx: number, cy: number, R: number) {
    const turn = Math.PI * 2;
    const g = ctx.createConicGradient((rot * 3.2) % turn, cx, cy);
    g.addColorStop(0, rgba(pal.glow, 0));
    g.addColorStop(0.72, rgba(pal.glow, 0));
    g.addColorStop(1, rgba(pal.glow, 0.3 + energy * 0.25));
    ctx.beginPath();
    ctx.arc(cx, cy, R * 1.08, 0, turn);
    ctx.arc(cx, cy, R * 0.42, 0, turn, true);
    ctx.fillStyle = g;
    ctx.fill();
  }

  // A soft dark disc, so the glow still reads over a white document.
  function drawHalo(cx: number, cy: number, r: number) {
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, "rgba(2, 10, 16, 0.88)");
    g.addColorStop(0.75, "rgba(2, 10, 16, 0.72)");
    g.addColorStop(1, "rgba(2, 10, 16, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  }

  // Deep teal vignette + faint grid.
  function drawBackdrop() {
    const bg = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, Math.max(W, H) * 0.7);
    // Over the desktop: thin enough to see it, dark enough to read against.
    bg.addColorStop(0, seeThrough ? "rgba(3, 12, 26, 0.58)" : "#06161c");
    bg.addColorStop(1, seeThrough ? "rgba(2, 8, 18, 0.72)" : "#020507");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = rgba(pal.dim, 0.08);
    ctx.lineWidth = 1;
    const step = 48;
    ctx.beginPath();
    for (let x = (W / 2) % step; x < W; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
    for (let y = (H / 2) % step; y < H; y += step) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
    ctx.stroke();
  }

  function drawRings(t: number, cx: number, cy: number, R: number, drawn: number) {
    // `drawn` is how much of each ring has been traced, 0 to 1.
    const full = Math.PI * 2 * drawn;
    drawSweep(cx, cy, R);
    ctx.save();
    ctx.shadowColor = rgba(pal.glow, 0.8);
    ctx.shadowBlur = 12;

    // 1. Outer tick ring, slow clockwise.
    const ticks = 120;
    for (let i = 0; i < ticks * drawn; i++) {
      const a = rot * 0.5 + (i / ticks) * Math.PI * 2;
      const long = i % 10 === 0;
      const r0 = R * 1.18, r1 = R * (long ? 1.25 : 1.21) + R * 0.09 * bars[(i * 4) % bars.length];
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ctx.strokeStyle = rgba(pal.main, long ? 0.8 : 0.35);
      ctx.lineWidth = long ? 2 : 1;
      ctx.stroke();
    }
    arc(cx, cy, R * 1.30, 0, full, rgba(pal.dim, 0.5), 1);

    // 2. Segmented arcs, counter-clockwise.
    for (let i = 0; i < 6; i++) {
      const a0 = -rot * 1.3 + i * (Math.PI / 3);
      arc(cx, cy, R * 1.08, a0, a0 + (Math.PI / 4.2) * drawn, rgba(pal.main, 0.75), 3);
    }
    // 3. Two long sweeping arcs, clockwise, faster.
    arc(cx, cy, R * 0.98, rot * 2.1, rot * 2.1 + Math.PI * 0.7, rgba(pal.glow, 0.9), 2);
    arc(cx, cy, R * 0.98, rot * 2.1 + Math.PI, rot * 2.1 + Math.PI * 1.45, rgba(pal.glow, 0.6), 2);

    // Two bright arcs that swell with whoever is talking.
    for (const from of [-rot * 0.7, -rot * 0.7 + Math.PI]) {
      arc(cx, cy, R * 1.135, from, from + (0.75 + energy * 0.7) * drawn, `rgba(238, 250, 255, ${0.8 + energy * 0.2})`, R * 0.018 * (1 + energy));
    }

    // 4. Dashed ring.
    ctx.setLineDash([4, 8]);
    arc(cx, cy, R * 0.90, 0, full, rgba(pal.main, 0.4), 1.5);
    ctx.setLineDash([]);

    // 5. Radial bars driven by voice (speaking) or mic (listening).
    const n = bars.length;
    for (let i = 0; i < n; i++) {
      let v: number;
      if (state === "speaking" && freq.length) {
        const k = Math.floor(((i < n / 2 ? i : n - i) / (n / 2)) * freq.length * 0.6);
        v = freq[k] / 255;
      } else {
        v = energy * (0.4 + 0.6 * Math.abs(Math.sin(i * 0.7 + t * 3)));
      }
      bars[i] += (v - bars[i]) * 0.25;
      const a = -rot * 0.8 + (i / n) * Math.PI * 2;
      const r0 = R * 0.62, r1 = r0 + R * (0.03 + bars[i] * 0.22);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ctx.strokeStyle = rgba(pal.main, 0.35 + bars[i] * 0.65);
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    arc(cx, cy, R * 0.60, 0, full, rgba(pal.main, 0.6), 1.5);

    // 6. Orbiting dots.
    for (let i = 0; i < 3; i++) {
      const a = rot * (3 + i) + i * 2.1;
      const r = R * (0.78 + i * 0.1);
      ctx.beginPath();
      ctx.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 3, 0, Math.PI * 2);
      ctx.fillStyle = rgba(pal.glow, 0.95);
      ctx.fill();
    }
    ctx.restore();

    // 7. Core glow + label.
    const coreR = R * (0.46 + energy * 0.06);
    const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreR);
    core.addColorStop(0, rgba(pal.glow, 0.45 + energy * 0.35));
    core.addColorStop(0.6, rgba(pal.glow, 0.12));
    core.addColorStop(1, rgba(pal.glow, 0));
    ctx.fillStyle = core;
    ctx.beginPath();
    ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
    ctx.fill();
    arc(cx, cy, R * 0.42, 0, Math.PI * 2, rgba(pal.main, 0.5), 1);

    ctx.save();
    ctx.font = `700 ${Math.round(R * 0.125)}px ${WIDE}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.shadowColor = rgba(pal.glow, 1);
    ctx.shadowBlur = 18 + energy * 20;
    ctx.fillStyle = rgba(pal.main, 0.95);
    spaced(label, cx, cy, R * 0.014);
    ctx.restore();

    // What the letters stand for, right under them: full screen only, it
    // would be unreadable in the overlay. The five initials are the bright ones.
    if (!overlay) {
      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = `600 ${Math.round(R * 0.048)}px 'Segoe UI', sans-serif`;
      ctx.shadowColor = rgba(pal.glow, 0.8);
      ctx.shadowBlur = 10;
      spaced(fullName, cx, cy + R * 0.13, R * 0.003, (i) =>
        rgba(pal.main, i === 0 || fullName[i - 1] === " " ? 1 : 0.7));
      // What he is doing, under the rim.
      ctx.font = `700 ${Math.round(R * 0.075)}px ${WIDE}`;
      ctx.fillStyle = rgba(pal.main, 0.95);
      spaced(STATE_WORD[state], cx, cy + R * 1.375, R * 0.02);
      ctx.restore();
    }

  }

  function frame(ms: number) {
    if (destroyed) return;
    requestAnimationFrame(frame);
    // Always on screen, so the overlay idles at ~20 fps instead of 60+.
    const quiet = state !== "thinking" && state !== "speaking" && !pulses.length;
    if (overlay && quiet && ms - lastDraw < 48) return;
    lastDraw = ms;
    draw(ms / 1000);
  }

  resize();
  window.addEventListener("resize", resize);
  requestAnimationFrame(frame);

  return {
    setState(s: OrbState) {
      if (s !== state && !still.matches) {
        pulses.push({ start: performance.now() / 1000, colour: PALETTES[s].main });
      }
      state = s;
    },
    setCallouts(list: Callout[]) { callouts = list; },
    voiceLevel: () => loud,
    setAnalyser(a: AnalyserNode | null) { analyser = a; },
    setMicLevel(level: number) { micLevel = level; },
    setOverlay(on: boolean) { overlay = on; scale = on ? 0.6 : 1; introAt = performance.now() / 1000; resize(); },
    setSeeThrough(on: boolean) { seeThrough = on; },
    destroy() {
      destroyed = true;
      window.removeEventListener("resize", resize);
    },
  };
}
