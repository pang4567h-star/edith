/**
 * EDITH — circular HUD visualization (2D canvas).
 *
 * A drop-in replacement for the particle orb: same `Orb` interface, plus a
 * microphone level. Concentric rotating rings around a glowing core with the
 * name in it; an inner ring of radial bars follows his voice while he speaks
 * and the microphone while he listens; a waveform strip runs under the rings.
 */

import type { Orb, OrbState } from "./orb";

export interface Hud extends Orb {
  setMicLevel(level: number): void;
  /** Transparent and small, for the desktop overlay. */
  setOverlay(on: boolean): void;
}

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
  let wave = new Uint8Array(0);
  let micLevel = 0;
  let W = 0, H = 0, dpr = 1;
  let overlay = false;
  let scale = 1;
  let lastDraw = 0;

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
  const history = new Float32Array(240);   // waveform strip, newest at the end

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
      wave = new Uint8Array(analyser.fftSize);
    }
    analyser.getByteFrequencyData(freq);
    analyser.getByteTimeDomainData(wave);
    let sum = 0;
    for (let i = 0; i < freq.length; i++) sum += freq[i];
    return sum / (freq.length * 255);
  }

  function draw(t: number) {
    // Palette and energy glide toward the current state.
    const target = PALETTES[state];
    pal.main = mix(pal.main, target.main, 0.06);
    pal.glow = mix(pal.glow, target.glow, 0.06);
    pal.dim = mix(pal.dim, target.dim, 0.06);
    pal.speed += (target.speed - pal.speed) * 0.05;

    const level = readAudio();
    const voice = state === "speaking" ? level : 0;
    const mic = state === "listening" ? Math.min(1, micLevel * 12) : 0;
    const want = Math.max(voice * 3.2, mic, state === "thinking" ? 0.25 + 0.15 * Math.sin(t * 6) : 0);
    energy += (Math.min(1, want) - energy) * 0.15;
    rot += 0.004 * pal.speed;

    ctx.clearRect(0, 0, W, H);

    // Overlay: small while waiting, full size while there is something to say.
    const busy = state === "thinking" || state === "speaking";
    scale += ((overlay && !busy ? 0.6 : 1) - scale) * 0.12;
    const cx = W / 2, cy = H * 0.46;
    const R = Math.min(W, H) * 0.27 * scale;

    if (overlay) drawHalo(cx, cy, R * 1.7);
    else drawBackdrop();
    drawRings(t, cx, cy, R);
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
    bg.addColorStop(0, "#06161c");
    bg.addColorStop(1, "#020507");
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

  function drawRings(t: number, cx: number, cy: number, R: number) {
    ctx.save();
    ctx.shadowColor = rgba(pal.glow, 0.8);
    ctx.shadowBlur = 12;

    // 1. Outer tick ring, slow clockwise.
    const ticks = 120;
    for (let i = 0; i < ticks; i++) {
      const a = rot * 0.5 + (i / ticks) * Math.PI * 2;
      const long = i % 10 === 0;
      const r0 = R * 1.18, r1 = R * (long ? 1.25 : 1.21);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ctx.strokeStyle = rgba(pal.main, long ? 0.8 : 0.35);
      ctx.lineWidth = long ? 2 : 1;
      ctx.stroke();
    }
    arc(cx, cy, R * 1.30, 0, Math.PI * 2, rgba(pal.dim, 0.5), 1);

    // 2. Segmented arcs, counter-clockwise.
    for (let i = 0; i < 6; i++) {
      const a0 = -rot * 1.3 + i * (Math.PI / 3);
      arc(cx, cy, R * 1.08, a0, a0 + Math.PI / 4.2, rgba(pal.main, 0.75), 3);
    }
    // 3. Two long sweeping arcs, clockwise, faster.
    arc(cx, cy, R * 0.98, rot * 2.1, rot * 2.1 + Math.PI * 0.7, rgba(pal.glow, 0.9), 2);
    arc(cx, cy, R * 0.98, rot * 2.1 + Math.PI, rot * 2.1 + Math.PI * 1.45, rgba(pal.glow, 0.6), 2);

    // 4. Dashed ring.
    ctx.setLineDash([4, 8]);
    arc(cx, cy, R * 0.90, 0, Math.PI * 2, rgba(pal.main, 0.4), 1.5);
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
    arc(cx, cy, R * 0.60, 0, Math.PI * 2, rgba(pal.main, 0.6), 1.5);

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
    ctx.font = `600 ${Math.round(R * 0.15)}px 'Segoe UI', sans-serif`;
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
      ctx.restore();
    }

    // 8. Waveform strip under the rings.
    history.copyWithin(0, 1);
    let amp = energy;
    if (state === "speaking" && wave.length) {
      let peak = 0;
      for (let i = 0; i < wave.length; i += 8) peak = Math.max(peak, Math.abs(wave[i] - 128) / 128);
      amp = Math.max(amp, peak);
    }
    history[history.length - 1] = amp * (0.6 + 0.4 * Math.sin(t * 40));
    const wy = cy + R * 1.45;
    const ww = Math.min(W * 0.5, R * 2.6);
    const wx = cx - ww / 2;
    ctx.save();
    ctx.shadowColor = rgba(pal.glow, 0.8);
    ctx.shadowBlur = 8;
    ctx.beginPath();
    for (let i = 0; i < history.length; i++) {
      const px = wx + (i / (history.length - 1)) * ww;
      const py = wy + history[i] * R * 0.18 * (i % 2 ? 1 : -1);
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = rgba(pal.main, 0.85);
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();
    ctx.strokeStyle = rgba(pal.dim, 0.5);
    ctx.beginPath();
    ctx.moveTo(wx, wy); ctx.lineTo(wx + ww, wy);
    ctx.stroke();
  }

  function frame(ms: number) {
    if (destroyed) return;
    requestAnimationFrame(frame);
    // Always on screen, so the overlay idles at ~20 fps instead of 60+.
    const quiet = state !== "thinking" && state !== "speaking";
    if (overlay && quiet && ms - lastDraw < 48) return;
    lastDraw = ms;
    draw(ms / 1000);
  }

  resize();
  window.addEventListener("resize", resize);
  requestAnimationFrame(frame);

  return {
    setState(s: OrbState) { state = s; },
    setAnalyser(a: AnalyserNode | null) { analyser = a; },
    setMicLevel(level: number) { micLevel = level; },
    setOverlay(on: boolean) { overlay = on; scale = on ? 0.6 : 1; resize(); },
    destroy() {
      destroyed = true;
      window.removeEventListener("resize", resize);
    },
  };
}
