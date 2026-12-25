/**
 * EDITH — Main entry point.
 *
 * Wires together the orb visualization, WebSocket communication,
 * speech recognition, and audio playback into a single experience.
 */

import { type OrbState } from "./orb";
import { createChatLog } from "./chatlog";
import type { createHoloDesk } from "./holo";
import { placePanels, resetPanels, watchPanels } from "./panels";
import { createTodo, type TodoReply } from "./todo";
import { createHud, fullRadius } from "./hud";
import { createGauges, createVoiceStrip, type SystemLoad } from "./gauges";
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
    listening: "",           // the word is under the ring
    thinking: "",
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
const banner = document.getElementById("work-banner")!;
let bannerTimer: number | undefined;
function workBanner(on: boolean) {
  document.documentElement.classList.toggle("working", on);
  banner.querySelector("b")!.textContent = on ? "WORKSPACE ONLINE" : "WORKSPACE CLOSED";
  banner.querySelector("span")!.textContent = on ? "집중할 준비가 됐어요" : "수고하셨어요";
  banner.hidden = true;
  void banner.offsetWidth;            // start the animation over
  banner.hidden = false;
  clearTimeout(bannerTimer);
  bannerTimer = window.setTimeout(() => { banner.hidden = true; }, 3600);
}
let linkLive = false;
let offlineAi = false;      // Claude's limit is spent; the model on this PC answers
const headLink = document.getElementById("head-link")!;
function showLink() { headLink.textContent = hudLink.textContent = !linkLive ? "OFFLINE" : offlineAi ? "LOCAL AI" : "ONLINE"; }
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
  document.documentElement.dataset.state = s;     // the panels take its colour
}

function pad(n: number) { return String(n).padStart(2, "0"); }

function tickHud() {
  const now = new Date();
  hudTime.textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  hudDate.textContent = now.toLocaleDateString("ko-KR", {
    year: "numeric", month: "2-digit", day: "2-digit", weekday: "short",
  });
  const up = Math.floor((Date.now() - pageStart) / 1000);
  hudUptime.textContent = `${pad(Math.floor(up / 3600))}:${pad(Math.floor(up / 60) % 60)}:${pad(up % 60)}`;
  const live = socket.isConnected();
  linkLive = live;
  showLink();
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
  clearInterval(typing);
  capText = capEdith.textContent = "";
  capEdith.classList.remove("show");
  fadeCaptionsLater();
}

// Loaded on first use: it brings three.js, which nothing else needs.
let holoDesk: ReturnType<typeof createHoloDesk> | null = null;
let holoVisible = true;
async function holo() {
  if (!holoDesk) {
    const m = await import("./holo");
    holoDesk ??= m.createHoloDesk(showError, () => handControl?.setVisible(handsVisible()));
    holoDesk.setVisible(holoVisible);
  }
  return holoDesk;
}

// Hand control, also loaded on first use. Not while the holo desk has the camera.
let handControl: ReturnType<typeof import("./hands").createHands> | null = null;
const handsVisible = () => holoVisible && !holoDesk?.isOpen();
async function hands(on: boolean) {
  if (!handControl) {
    if (!on) return;
    const m = await import("./hands");
    handControl ??= m.createHands(showError, () => onActivity(),
      (now) => document.getElementById("btn-hands")!.classList.toggle("lit", now));
    handControl.setVisible(handsVisible());
  }
  handControl.set(on);
}
document.getElementById("btn-hands")!.addEventListener("click", (e) => {
  e.stopPropagation();
  toggleHands();
});
function toggleHands() {
  const on = !handControl?.isOn();
  if (on) onSummon();                  // the panels are on the full screen only
  hands(on).catch(() => showError("손동작을 불러오지 못했어요."));
}

async function cameraShot(id: string) {
  let data: string | null = null;
  try { data = await (await holo()).shot(); } catch (e) { console.warn("[camera]", e); }
  socket.send({ type: "camera_shot", id, data });
}

const chat = createChatLog(document.getElementById("chat-lines")!, () => userLabel);

let capUtt = -1;
let capText = "";                       // all of it; the page types it out
let typing: number | undefined;
function captionEdith(text: string, utt: number) {
  if (utt !== capUtt) { capUtt = utt; capText = "EDITH · "; capEdith.textContent = capText; }
  capText += (capText.endsWith("· ") ? "" : " ") + text;
  capEdith.classList.add("show");
  clearInterval(typing);
  typing = window.setInterval(() => {
    const n = capEdith.textContent!.length, left = capText.length - n;
    // Never far behind the voice, however long the sentence is.
    capEdith.textContent = capText.slice(0, n + Math.max(1, Math.ceil(left / 25)));
    capEdith.scrollTop = capEdith.scrollHeight;
    if (left <= 1) clearInterval(typing);
  }, 30);
  fadeCaptionsLater();
}

fetch("/api/settings/status")
  .then((r) => r.json())
  .then((d) => { const n = d?.env_keys_set?.user_name; if (n) { userLabel = String(n); chat.renamed(); } })
  .catch(() => {});

// ---------------------------------------------------------------------------
// Init components
// ---------------------------------------------------------------------------

const canvas = document.getElementById("orb-canvas") as HTMLCanvasElement;
const orb = createHud(canvas);

// The panels are laid out for a 1280x700 window and grow with a bigger one.
// The left column is as wide as the space beside the ring allows.
function sizePanels() {
  const w = window.innerWidth, h = window.innerHeight;
  const ui = Math.max(0.75, Math.min(3, w / 1280, h / 700));
  const beside = (w / 2 - fullRadius(w, h) * 1.35) / ui - 44;
  const root = document.documentElement.style;
  root.setProperty("--ui", ui.toFixed(3));
  root.setProperty("--side", `${Math.round(Math.max(230, Math.min(w / h < 1.5 ? 250 : 340, beside)))}px`);
}
sizePanels();
placePanels();
watchPanels();
window.addEventListener("resize", () => { sizePanels(); placePanels(); });

// ── desktop shell: overlay mode, memo panel (desktop/preload.js) ──────────
// Absent in a plain browser, where the page simply stays full-window.
interface DesktopShell {
  onMode(cb: (mode: string, visiting: boolean) => void): void;
  onCommand?(cb: (command: string) => void): void;
  ready(): void;
  setGaming(on: boolean): void;
  dragStart(): void;
  dragEnd(): void;
  setInteractive(on: boolean): void;
  /** `visiting`: open only until the conversation is over. */
  setMode(mode: "full" | "overlay", visiting: boolean): void;
  todo?(action: string, text?: string): Promise<TodoReply>;
  toggleMode(): void;
  toggleMemo(): void;
}
const shell = (window as { edithDesktop?: DesktopShell }).edithDesktop;
let todo: ReturnType<typeof createTodo> | null = null;
let onSummon = () => {}, onDismiss = () => {}, onActivity = () => {};
let stepAside: (why: string, on: boolean) => void = () => {};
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
  document.documentElement.classList.add("desktop");
  orb.setSeeThrough(true);
  let mode = "";
  if (shell.todo) {
    const ask = shell.todo;
    todo = createTodo(document.getElementById("hud-todo")!, ask, () => !inOverlay());
  }
  let visiting = false;
  shell.onCommand?.((command) => {
    if (command === "hands") toggleHands();
    else if (command === "panels-reset") resetPanels();
  });
  shell.onMode((m, v) => {
    mode = m;
    visiting = v;
    holoVisible = m !== "overlay";
    holoDesk?.setVisible(holoVisible);
    handControl?.setVisible(handsVisible());
    onActivity();
    interactive = false;
    document.documentElement.classList.toggle("overlay", mode === "overlay");
    orb.setOverlay(mode === "overlay");
    if (mode !== "overlay") { pollLoad(); pollWeather(); chat.toEnd(); todo?.refresh(); }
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
  // So does a look at the screen, or the picture would be of EDITH.
  let steppedAside: { visiting: boolean } | null = null;
  const reasons = new Set<string>();
  stepAside = (why, on) => {
    if (on) reasons.add(why); else reasons.delete(why);
    if (reasons.size && mode === "full" && !steppedAside) {
      steppedAside = { visiting };
      shell.setMode("overlay", false);
    } else if (!reasons.size && steppedAside) {
      const back = steppedAside;
      steppedAside = null;
      if (mode === "overlay") shell.setMode("full", back.visiting);
    }
  };

  // Called by name: open the full screen, and shrink again once nobody has
  // said or touched anything for a while. A full screen the user opened with
  // the button stays until they close it.
  const LINGER_MS = 60_000;
  let quietTimer: number | undefined;
  onActivity = () => {
    clearTimeout(quietTimer);
    if (!visiting) return;
    quietTimer = window.setTimeout(() => {
      const busy = currentState === "thinking" || currentState === "speaking"
        || holoDesk?.isOpen()
        || document.querySelector("#settings-container.open");
      if (busy) onActivity(); else shell.setMode("overlay", false);
    }, LINGER_MS);
  };
  for (const ev of ["pointermove", "pointerdown", "wheel", "keydown"]) {
    window.addEventListener(ev, () => onActivity(), { passive: true });
  }
  onSummon = () => { if (!reasons.size) shell.setMode("full", true); onActivity(); };
  onDismiss = () => { steppedAside = null; shell.setMode("overlay", false); };
  let last = false, told = false;
  const pollGame = async () => {
    try {
      const r = await fetch("/api/game");
      if (r.ok) {
        const state = await r.json();
        const now = Boolean(state.gaming);
        stepAside("task", Boolean(state.pc_task));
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
const gauges = createGauges();
let engine: SystemLoad["engine"];
let compute = "";

// The labels round the ring say what EDITH runs on right now.
function callouts() {
  const voice = { qwen: "QWEN3 VOICE", fish: "FISH AUDIO", windows: "WINDOWS VOICE" }[engine?.voice ?? ""] ?? "NO VOICE";
  orb.setCallouts(!engine ? [] : [
    { title: "VOICE INPUT", value: isMuted ? "MUTED" : engine.stt === "local" ? "WHISPER · LOCAL" : "BROWSER" },
    { title: "NEURAL CORE", value: `${engine.local ? "LOCAL" : "CLAUDE"} · ${engine.model.toUpperCase()}` },
    { title: "COMPUTE", value: compute },
    { title: "VOICE SYNTH", value: voice },
  ]);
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
      gauges.show(d);
      engine = d.engine;
      compute = `CPU ${Math.round(d.cpu)}%` + (d.gpu ? ` · GPU ${Math.round(d.gpu.load)}%` : "");
      callouts();
    }
  } catch {
    hudLoad.hidden = true;      // server gone: an old number would be a lie
    document.getElementById("hud-net")!.hidden = true;
    orb.setCallouts([]);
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
let unvoiced = -1;                      // each is a caption of its own

// ── typing instead of speaking, and the music buttons ─────────────────────
const typeLine = document.getElementById("type-line") as HTMLInputElement;
document.getElementById("hud-type")!.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = typeLine.value.trim();
  if (!text) return;
  if (!socket.isConnected()) { showError("서버와 연결이 끊겨서 보내지 못했어요."); return; }
  audioPlayer.stop();
  socket.send({ type: "transcript", text, isFinal: true, typed: true });
  captionUser(text);
  typeLine.value = "";
});
for (const b of document.querySelectorAll<HTMLButtonElement>(".media-keys button")) {
  b.addEventListener("click", () => {
    fetch("/api/media", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: b.dataset.key }),
    }).then((r) => { if (!r.ok) throw new Error(); })
      .catch(() => showError("음악 버튼이 듣지 않아요."));
  });
}
document.getElementById("hud-keys")!.hidden = !shell;     // the shortcuts are the desktop app's
let heardLevel = 0;
createVoiceStrip(document.getElementById("voice-strip") as HTMLCanvasElement,
  () => (currentState === "speaking" ? orb.voiceLevel() * 3 : isMuted ? 0 : heardLevel * 9), () => !inOverlay());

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
    heardLevel = level;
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
    chat.reconnected();
    stepAside("look", false);       // its "off" may have gone down with the old connection
    muteMicDuringSpeech = Boolean(msg.muteMicDuringSpeech);
    if (!sttMode) {
      sttMode = msg.stt === "browser" && hasWebSpeech ? "browser" : "local";
      sttModeReady();
    }
  } else if (type === "said") {
    chat.user(String(msg.text ?? ""));
    onActivity();
  } else if (type === "summon") {
    onSummon();
  } else if (type === "holo") {
    if (msg.action === "open") { onSummon(); holo().then((h) => h.open()); }
    else if (msg.action === "clear") holoDesk?.clear();
    else holoDesk?.close();
    onActivity();
  } else if (type === "holo_card") {
    onSummon();
    holo().then(async (h) => { await h.open(); h.card(msg as never); });
  } else if (type === "holo_article") {
    onSummon();
    holo().then(async (h) => { await h.open(); h.article(msg as never); });
  } else if (type === "holo_build") {
    onSummon();
    holo().then(async (h) => { await h.open(); h.build(msg as never); });
  } else if (type === "hands") {
    if (msg.action === "toggle") { toggleHands(); return; }
    if (msg.action === "reset") resetPanels();
    else {
      if (msg.action === "on") onSummon();
      hands(msg.action === "on").catch(() => showError("손동작을 불러오지 못했어요."));
    }
  } else if (type === "work") {
    workBanner(!!msg.on);
    onActivity();
  } else if (type === "offline") {
    offlineAi = !!msg.on;
    showLink();
  } else if (type === "todo") {
    const id = String(msg.id);
    (todo ? todo.run(String(msg.action), String(msg.text ?? "")) : Promise.resolve({ error: "no_app" }))
      .then((reply) => socket.send({ type: "todo", id, reply }));
  } else if (type === "camera_shot") {
    cameraShot(String(msg.id));
  } else if (type === "dismiss") {
    holoDesk?.close();
    onDismiss();
  } else if (type === "step_aside") {
    stepAside("look", Boolean(msg.on));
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
      chat.edith(String(msg.text), Number(msg.utt), Number(msg.idx));
      onActivity();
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
    captionEdith(String(msg.text), --unvoiced);
    chat.edith(String(msg.text));
  } else if (type === "notice") {
    // Shown, never spoken. The server sends one when it is about to be busy
    // for a few seconds (a context rotation), and an empty string to clear it.
    // Without it the pause looks like a crash.
    const text = String(msg.text ?? "");
    statusEl.textContent = text;
    if (text) { console.log("[notice]", text); captionEdith(text, --unvoiced); }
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
