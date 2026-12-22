/**
 * EDITH — Main entry point.
 *
 * Wires together the orb visualization, WebSocket communication,
 * speech recognition, and audio playback into a single experience.
 */

import { type OrbState } from "./orb";
import { createHud } from "./hud";
import { createVoiceInput, createAudioPlayer, createMicMonitor, type VoiceInput } from "./voice";
import { createLocalVoiceInput } from "./localvoice";
import { createSocket } from "./ws";
import { openSettings, checkFirstTimeSetup, showVoiceSettings } from "./settings";
import "./style.css";

// ---------------------------------------------------------------------------
// State machine
// ---------------------------------------------------------------------------

type State = "idle" | "listening" | "thinking" | "speaking" | "compacting";
let currentState: State = "idle";
let isMuted = false;

const statusEl = document.getElementById("status-text")!;
const errorEl = document.getElementById("error-text")!;

function showError(msg: string) {
  errorEl.textContent = msg;
  errorEl.style.opacity = "1";
  setTimeout(() => {
    errorEl.style.opacity = "0";
  }, 5000);
}

function updateStatus(state: State) {
  const labels: Record<State, string> = {
    idle: "",
    listening: "listening...",
    thinking: "thinking...",
    speaking: "",
    compacting: "",          // the notice banner carries the words; the orb carries the state
  };
  statusEl.textContent = labels[state];
}

// ---------------------------------------------------------------------------
// HUD panels: clock, system status, captions
// ---------------------------------------------------------------------------

const hudTime = document.getElementById("hud-time")!;
const hudDate = document.getElementById("hud-date")!;
const hudStateEl = document.getElementById("hud-state")!;
const hudLink = document.getElementById("hud-link")!;
const hudUptime = document.getElementById("hud-uptime")!;
const hudMic = document.getElementById("hud-mic")!;
const capUser = document.getElementById("hud-cap-user")!;
const capEdith = document.getElementById("hud-cap-edith")!;
const pageStart = Date.now();
let userLabel = "YOU";

const STATE_LABEL: Record<State, string> = {
  idle: "STANDBY", listening: "LISTENING", thinking: "THINKING",
  speaking: "SPEAKING", compacting: "REBOOTING",
};

function hudState(s: State) {
  hudStateEl.textContent = STATE_LABEL[s];
  hudStateEl.dataset.state = s;
}

function pad(n: number) { return String(n).padStart(2, "0"); }

function tickHud() {
  const now = new Date();
  hudTime.textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  hudDate.textContent = now.toLocaleDateString(undefined, {
    year: "numeric", month: "2-digit", day: "2-digit", weekday: "short",
  });
  const up = Math.floor((Date.now() - pageStart) / 1000);
  hudUptime.textContent = `${pad(Math.floor(up / 3600))}:${pad(Math.floor(up / 60) % 60)}:${pad(up % 60)}`;
  const live = socket.isConnected();
  hudLink.textContent = live ? "ONLINE" : "OFFLINE";
  hudLink.dataset.ok = String(live);
}

let capTimer: number | undefined;
function fadeCaptionsLater() {
  if (capTimer) clearTimeout(capTimer);
  capTimer = window.setTimeout(() => {
    capUser.classList.remove("show");
    capEdith.classList.remove("show");
  }, 12000);
}

function captionUser(text: string) {
  capUser.textContent = `${userLabel} · ${text}`;
  capUser.classList.add("show");
  capEdith.textContent = "";
  capEdith.classList.remove("show");
  fadeCaptionsLater();
}

let capUtt = -1;
function captionEdith(text: string, utt: number) {
  if (utt !== capUtt) { capUtt = utt; capEdith.textContent = "EDITH · "; }
  capEdith.textContent += (capEdith.textContent!.endsWith("· ") ? "" : " ") + text;
  capEdith.classList.add("show");
  fadeCaptionsLater();
}

fetch("/api/settings/status")
  .then((r) => r.json())
  .then((d) => { const n = d?.env_keys_set?.user_name; if (n) userLabel = String(n); })
  .catch(() => {});

// ---------------------------------------------------------------------------
// Init components
// ---------------------------------------------------------------------------

const canvas = document.getElementById("orb-canvas") as HTMLCanvasElement;
const orb = createHud(canvas);

// ── desktop shell: overlay mode, memo panel (desktop/preload.js) ──────────
// Absent in a plain browser, where the page simply stays full-window.
interface DesktopShell {
  onMode(cb: (mode: string) => void): void;
  ready(): void;
  setGaming(on: boolean): void;
  dragStart(): void;
  dragEnd(): void;
  setInteractive(on: boolean): void;
  toggleMode(): void;
  toggleMemo(): void;
}
const shell = (window as { edithDesktop?: DesktopShell }).edithDesktop;
const inOverlay = () => document.documentElement.classList.contains("overlay");
if (shell) {
  let interactive = false;
  // The overlay window lets every click through, except while the pointer is
  // on something of EDITH's: a button, or the ring itself, which is the handle
  // she is dragged by. Captions are pointer-events: none, so elementFromPoint
  // already looks straight past them.
  const onRing = (e: MouseEvent) => {
    const b = canvas.getBoundingClientRect();
    return Math.hypot(e.clientX - (b.left + b.width / 2), e.clientY - (b.top + b.height * 0.46)) < b.width * 0.24;
  };
  let dragging = false;
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !inOverlay() || !onRing(e)) return;
    dragging = true;
    canvas.setPointerCapture(e.pointerId);
    shell.dragStart();
  });
  const drop = () => { if (dragging) { dragging = false; shell.dragEnd(); } };
  canvas.addEventListener("pointerup", drop);
  canvas.addEventListener("pointercancel", drop);
  canvas.addEventListener("lostpointercapture", drop);

  document.addEventListener("mousemove", (e) => {
    if (dragging) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const on = el === canvas ? onRing(e)
      : !!el && el !== document.body && el !== document.documentElement;
    canvas.style.cursor = inOverlay() && on ? "move" : "";
    if (on === interactive) return;
    interactive = on;
    shell.setInteractive(on);
  });
  let mode = "";
  shell.onMode((m) => {
    mode = m;
    interactive = false;
    document.documentElement.classList.toggle("overlay", mode === "overlay");
    orb.setOverlay(mode === "overlay");
    if (mode !== "overlay") { pollLoad(); pollWeather(); }
  });
  for (const [id, act] of [["btn-memo", shell.toggleMemo], ["btn-mode", shell.toggleMode]] as const) {
    const b = document.getElementById(id) as HTMLButtonElement;
    b.hidden = false;
    b.addEventListener("click", (e) => { e.stopPropagation(); act(); });
  }
  shell.ready();

  // A game on the main monitor sends EDITH to the second one. Two readings
  // must agree, so a splash screen or an alt-tab flicker moves nothing.
  // A PC task needs to see and reach what is under EDITH, so the full screen
  // steps aside for it and comes back afterwards.
  let steppedAside = false;
  const makeRoom = (busy: boolean) => {
    if (busy && mode === "full") { steppedAside = true; shell.toggleMode(); }
    else if (!busy && steppedAside) {
      steppedAside = false;
      if (mode === "overlay") shell.toggleMode();
    }
  };
  let last = false, told = false;
  const pollGame = async () => {
    try {
      const r = await fetch("/api/game");
      if (r.ok) {
        const state = await r.json();
        const now = Boolean(state.gaming);
        makeRoom(Boolean(state.pc_task));
        if (now === last && now !== told) { told = now; shell.setGaming(now); }
        last = now;
      }
    } catch { /* server away: stay where we are */ }
    setTimeout(pollGame, 1500);
  };
  pollGame();
}

// ── CPU / RAM gauges ──────────────────────────────────────────────────────
const hudLoad = document.getElementById("hud-load")!;

function setGauge(id: string, pct: number) {
  const box = document.getElementById(`gauge-${id}`)!;
  const v = Math.max(0, Math.min(100, pct));
  document.getElementById(`${id}-value`)!.textContent = `${Math.round(v)}%`;
  box.style.setProperty("--pct", String(v));
  box.dataset.level = v >= 90 ? "high" : v >= 70 ? "warm" : "ok";
}

let loadTimer: number | undefined;
async function pollLoad() {
  clearTimeout(loadTimer);
  if (inOverlay()) return;      // not shown there; the mode switch restarts it
  try {
    const r = await fetch("/api/system");
    const d = r.ok ? await r.json() : null;
    hudLoad.hidden = !d?.available;
    if (d?.available) {
      setGauge("cpu", d.cpu);
      setGauge("ram", d.ram);
      const gb = (n: number) => (n / 1024 ** 3).toFixed(1);
      document.getElementById("ram-detail")!.textContent = `${gb(d.ram_used)} / ${gb(d.ram_total)} GB`;
    }
  } catch {
    hudLoad.hidden = true;      // server gone: an old number would be a lie
  }
  loadTimer = window.setTimeout(pollLoad, 2000);
}

// ── today's weather ───────────────────────────────────────────────────────
const hudWeather = document.getElementById("hud-weather")!;
let weatherTimer: number | undefined;
async function pollWeather() {
  clearTimeout(weatherTimer);
  if (inOverlay()) return;
  let ok = false;
  try {
    const r = await fetch("/api/weather");
    const d = r.ok ? await r.json() : null;
    ok = Boolean(d?.available);
    if (ok) {
      const put = (id: string, text: string) => { document.getElementById(id)!.textContent = text; };
      put("wx-label", d.label);
      put("wx-temp", `${Math.round(d.temp)}${d.unit}`);
      put("wx-sky", d.sky);
      put("wx-range", `${Math.round(d.high)}° / ${Math.round(d.low)}°`);
      put("wx-rain", d.rain == null ? "--" : `${d.rain}%`);
    }
  } catch { /* shown as absent, below */ }
  hudWeather.hidden = !ok;
  weatherTimer = window.setTimeout(pollWeather, ok ? 10 * 60_000 : 30_000);
}
if (!shell) { pollLoad(); pollWeather(); }   // the desktop shell says when, via onMode

const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
const WS_URL = `${wsProto}//${window.location.host}/ws/voice`;
const socket = createSocket(WS_URL);

const audioPlayer = createAudioPlayer();
orb.setAnalyser(audioPlayer.getAnalyser());

let muteMicDuringSpeech = false;

function transition(newState: State) {
  if (newState === currentState) return;
  currentState = newState;
  const btn = document.getElementById("hush");
  if (btn) (btn as HTMLButtonElement).hidden = newState !== "speaking";
  orb.setState(newState as OrbState);
  updateStatus(newState);
  hudState(newState);

  if (isMuted) return;
  // Local recognition hears the speakers as well as the user: stop recording
  // while he talks (Esc or the Stop button still cut him off).
  if (newState === "speaking" && (muteMicDuringSpeech || sttMode === "local")) {
    voiceInput.pause();
  } else {
    voiceInput.resume();
  }
}

// ---------------------------------------------------------------------------
// Voice input
// ---------------------------------------------------------------------------

// Two recognisers behind one interface. "local": the page records and the
// server transcribes with Whisper (works anywhere, including the EDITH app
// window). "browser": Chrome's Web Speech API. The server says which in its
// "config" frame; with no Web Speech API at all, local is the only choice.
type SttMode = "local" | "browser";
const hasWebSpeech = Boolean((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
let sttMode: SttMode | null = hasWebSpeech ? null : "local";
let sttModeReady: () => void = () => {};
const sttModeKnown = new Promise<void>((res) => { sttModeReady = res; if (sttMode) res(); });
setTimeout(() => { if (!sttMode) { sttMode = "local"; sttModeReady(); } }, 4000);

const localInput = createLocalVoiceInput(
  (pcm: string) => {
    micMonitor.sawSpeech();
    socket.send({ type: "speech_audio", data: pcm });
  },
  (msg: string) => showError(msg),
  (event: string) => socket.send({ type: "mic", text: event }),
);

let activeInput: VoiceInput | null = null;
let wantRunning = false;
let wantPaused = false;
const voiceInput: VoiceInput = {
  start() {
    wantRunning = true;
    sttModeKnown.then(() => {
      if (!wantRunning || activeInput) return;
      activeInput = sttMode === "browser" ? browserInput : localInput;
      socket.send({ type: "mic", text: `speech recognition: ${sttMode}` });
      activeInput.start();
      if (wantPaused) activeInput.pause();
    });
  },
  stop() { wantRunning = false; activeInput?.stop(); activeInput = null; },
  pause() { wantPaused = true; activeInput?.pause(); },
  resume() { wantPaused = false; activeInput?.resume(); },
  restart(reason: string) { activeInput?.restart(reason); },
};

const browserInput = createVoiceInput(
  (text: string) => {
    // The server decides whether this is echo, a barge-in, or a new turn.
    micMonitor.sawSpeech();
    socket.send({ type: "transcript", text, isFinal: true });
    captionUser(text);
  },
  (text: string) => {
    micMonitor.sawSpeech();
    socket.send({ type: "interim", text });
  },
  (msg: string) => {
    showError(msg);
  },
  (event: string) => {
    // Mirror the recogniser's lifecycle to the server log. Going deaf is a
    // browser-side failure the server cannot otherwise see at all, and the
    // console it used to be confined to is never open when it happens.
    socket.send({ type: "mic", text: event });
  }
);

// A live meter for the microphone itself. If this moves when you speak, the
// microphone is working — whatever else is or is not happening. It answers
// "is it even hearing me?" without a log, a console or anyone to ask.
const micDot = document.createElement("div");
micDot.id = "mic-level";
micDot.title = "microphone input";
document.body.appendChild(micDot);

const micMonitor = createMicMonitor(
  (level: number) => {
    const pct = Math.min(100, Math.round(level * 900));
    micDot.style.setProperty("--level", `${pct}%`);
    micDot.classList.toggle("is-hot", level > 0.02);
    orb.setMicLevel(level);
    hudMic.style.width = `${pct}%`;
  },
  (event: string) => {
    socket.send({ type: "mic", text: event });
    // Proven deaf: sound going in, nothing coming out. Do not wait for the
    // rotation timer to happen along — measured once at 21 seconds, all of
    // it lost. Rebuild the recogniser now.
    if (event.startsWith("DEAF")) voiceInput.restart("deaf: audio in, no results");
  }
);

// ── stopping him ──────────────────────────────────────────────────────────
// Escape, or the button that appears while he is talking. Not a spoken word:
// his voice comes back through the microphone garbled, and a mis-hear that
// looked like "stop" would cut him off at random. A keystroke cannot be
// misheard.
const hushBtn = document.createElement("button");
hushBtn.id = "hush";
hushBtn.type = "button";
hushBtn.textContent = "Stop";
hushBtn.title = "Stop speaking (Esc)";
hushBtn.hidden = true;
document.body.appendChild(hushBtn);

function hush() {
  if (currentState !== "speaking") return;
  // Locally first: the round trip is real and silence should be instant.
  audioPlayer.stop();
  socket.send({ type: "hush" });
  transition(isMuted ? "idle" : "listening");
}

hushBtn.addEventListener("click", hush);
window.addEventListener("keydown", (e: KeyboardEvent) => {
  if (e.key === "Escape") { e.preventDefault(); hush(); }
});

audioPlayer.onPlayed((utt, idx) => {
  socket.send({ type: "played", utt, idx });
});

// End of speech is the server's call (`status: idle` after every chunk is
// acked); a transient empty queue mid-utterance must not flip the UI.
audioPlayer.onFinished(() => {});

audioPlayer.onNeedsGesture(() => {
  showError("Click anywhere to enable audio");
});

// ---------------------------------------------------------------------------
// WebSocket messages
// ---------------------------------------------------------------------------

socket.onMessage((msg) => {
  const type = msg.type as string;

  if (type === "config") {
    muteMicDuringSpeech = Boolean(msg.muteMicDuringSpeech);
    if (!sttMode) {
      sttMode = msg.stt === "browser" && hasWebSpeech ? "browser" : "local";
      sttModeReady();
    }
  } else if (type === "heard") {
    // What Whisper made of the last utterance: caption it.
    captionUser(String(msg.text ?? ""));
  } else if (type === "audio") {
    const data = msg.data as string;
    if (data) {
      if (currentState !== "speaking") transition("speaking");
      audioPlayer.enqueue(data, Number(msg.utt), Number(msg.idx));
    }
    if (msg.text) {
      console.log("[EDITH]", msg.text);
      captionEdith(String(msg.text), Number(msg.utt));
    }
  } else if (type === "stop") {
    audioPlayer.stop();
    transition(isMuted ? "idle" : "listening");
  } else if (type === "voice_settings") {
    const v = { volume: Number(msg.volume), speed: Number(msg.speed), pitch: Number(msg.pitch) };
    audioPlayer.setVoice(v.volume, v.pitch);
    showVoiceSettings(v);
  } else if (type === "drop_queued") {
    audioPlayer.dropQueued();
  } else if (type === "status") {
    const state = msg.state as string;
    if (state === "thinking") transition("thinking");
    else if (state === "speaking") transition("speaking");
    else if (state === "compacting") transition("compacting");
    else if (state === "idle") transition(isMuted ? "idle" : "listening");
  } else if (type === "text") {
    // A chunk TTS could not voice: show it instead of losing it
    console.log("[EDITH]", msg.text);
    statusEl.textContent = String(msg.text);
  } else if (type === "notice") {
    // Shown, never spoken. The server sends one when it is about to be busy
    // for a few seconds (a context rotation), and an empty string to clear it.
    // Without it the pause looks like a crash.
    const text = String(msg.text ?? "");
    statusEl.textContent = text;
    if (text) console.log("[notice]", text);
  }
});

// ---------------------------------------------------------------------------
// Kick off
// ---------------------------------------------------------------------------

tickHud();
setInterval(tickHud, 1000);

// Start listening after a brief delay for the orb to render
setTimeout(() => {
  voiceInput.start();
  if (currentState !== "speaking") transition("listening");
}, 1000);

// Resume AudioContext on ANY user interaction (browser autoplay policy)
function ensureAudioContext() {
  const ctx = audioPlayer.getAnalyser().context as AudioContext;
  if (ctx.state === "suspended") {
    ctx.resume().then(() => console.log("[audio] context resumed"));
  }
}
document.addEventListener("click", ensureAudioContext);
document.addEventListener("touchstart", ensureAudioContext);
document.addEventListener("keydown", ensureAudioContext, { once: true });

// Try to resume audio context on load
ensureAudioContext();

// ---------------------------------------------------------------------------
// UI Controls
// ---------------------------------------------------------------------------

const btnMute = document.getElementById("btn-mute")!;
const btnMenu = document.getElementById("btn-menu")!;
const menuDropdown = document.getElementById("menu-dropdown")!;
const btnRestart = document.getElementById("btn-restart")!;
const btnFixSelf = document.getElementById("btn-fix-self")!;

btnMute.addEventListener("click", (e) => {
  e.stopPropagation();
  isMuted = !isMuted;
  btnMute.classList.toggle("muted", isMuted);
  if (isMuted) {
    voiceInput.pause();
    transition("idle");
  } else {
    voiceInput.resume();
    transition("listening");
  }
});

btnMenu.addEventListener("click", (e) => {
  e.stopPropagation();
  menuDropdown.style.display = menuDropdown.style.display === "none" ? "block" : "none";
});

document.addEventListener("click", () => {
  menuDropdown.style.display = "none";
});

btnRestart.addEventListener("click", async (e) => {
  e.stopPropagation();
  menuDropdown.style.display = "none";
  statusEl.textContent = "restarting...";
  try {
    await fetch("/api/restart", { method: "POST" });
    // Wait a few seconds then reload
    setTimeout(() => window.location.reload(), 4000);
  } catch {
    statusEl.textContent = "restart failed";
  }
});

btnFixSelf.addEventListener("click", (e) => {
  e.stopPropagation();
  menuDropdown.style.display = "none";
  // Activate work mode on the WebSocket session (EDITH becomes Claude Code's voice)
  // Milestone 1 has no tools yet; "Fix yourself" returns as a brain tool later.
  statusEl.textContent = "fix-yourself is not available in this build";
});

// Settings button
const btnSettings = document.getElementById("btn-settings")!;
btnSettings.addEventListener("click", (e) => {
  e.stopPropagation();
  menuDropdown.style.display = "none";
  if (inOverlay()) shell?.toggleMode();      // the panel needs a real window
  openSettings();
});

// First-time setup detection — check after a short delay for server readiness
setTimeout(() => {
  if (inOverlay()) return;
  checkFirstTimeSetup();
}, 2000);

// ── game mode: turn everything off ────────────────────────────────────────
// One click stops the app window, the page server, the EDITH server, the
// brain and Whisper, so nothing is left on the GPU or CPU while a game runs.
// The desktop EDITH icon starts it all again.
const btnPower = document.getElementById("btn-power")!;
btnPower.addEventListener("click", async (e) => {
  e.stopPropagation();
  const ok = window.confirm(
    "게임 모드: EDITH를 완전히 끌까요?\n\n" +
    "앱 창, 서버, 음성 인식(GPU)까지 모두 꺼져서 게임 성능에 영향을 주지 않아요.\n" +
    "다시 켜려면 바탕화면의 EDITH 아이콘을 누르세요."
  );
  if (!ok) return;
  voiceInput.stop();
  audioPlayer.stop();
  statusEl.textContent = "게임 모드 — EDITH를 끄는 중...";
  try {
    const r = await fetch("/api/shutdown", { method: "POST" });
    if (!r.ok) throw new Error(String(r.status));
  } catch {
    statusEl.textContent = "끄지 못했어요. 시작 메뉴의 EDITH Stop을 써 주세요.";
  }
});
