/**
 * JARVIS — microphone capture for local (Whisper) speech recognition.
 *
 * The browser's Web Speech API exists only in Google Chrome. This records the
 * microphone itself, cuts it into utterances with a small energy-based voice
 * activity detector, and hands each one over as 16 kHz mono 16-bit PCM
 * (base64) for the server to transcribe. Same interface as the Web Speech
 * input, so main.ts can use either.
 */

import type { VoiceInput } from "./voice";

const TARGET_RATE = 16000;
const FRAME = 2048;                 // samples per processing block
const START_FRAMES = 2;             // loud blocks in a row to call it speech
const END_SILENCE_MS = 750;         // quiet this long ends the utterance
const PRE_ROLL_MS = 350;            // keep this much from before the start
const MIN_SPEECH_MS = 300;          // shorter than this is a click
const MAX_UTTERANCE_MS = 25000;     // cut off a runaway recording
const MIN_THRESHOLD = 0.012;        // RMS floor, whatever the room noise

export function createLocalVoiceInput(
  onUtterance: (pcm16Base64: string, seconds: number) => void,
  onError: (msg: string) => void,
  onEvent: (event: string) => void,
): VoiceInput {
  let ctx: AudioContext | null = null;
  let stream: MediaStream | null = null;
  let node: ScriptProcessorNode | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let running = false;
  let paused = false;

  let noise = 0.005;                // slow-moving estimate of the room
  let loudRun = 0;
  let inSpeech = false;
  let silenceMs = 0;
  let speechMs = 0;
  let pre: Float32Array[] = [];
  let preMs = 0;
  let chunks: Float32Array[] = [];
  let rate = 48000;

  function blockMs() { return (FRAME / rate) * 1000; }

  function reset() {
    loudRun = 0; inSpeech = false; silenceMs = 0; speechMs = 0;
    pre = []; preMs = 0; chunks = [];
  }

  function rms(buf: Float32Array) {
    let s = 0;
    for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
    return Math.sqrt(s / buf.length);
  }

  function finish() {
    const ms = speechMs;
    const parts = chunks;
    reset();
    if (ms < MIN_SPEECH_MS) return;
    const pcm = toPcm16(parts, rate);
    onEvent(`utterance ${(pcm.length / TARGET_RATE).toFixed(1)}s`);
    onUtterance(base64(pcm), pcm.length / TARGET_RATE);
  }

  function onBlock(buf: Float32Array) {
    if (paused) { if (inSpeech || pre.length) reset(); return; }
    const level = rms(buf);
    const threshold = Math.max(MIN_THRESHOLD, noise * 3.5);
    const loud = level > threshold;
    const ms = blockMs();

    if (!inSpeech) {
      // Track the room only while nobody is talking.
      noise = noise * 0.97 + Math.min(level, 0.05) * 0.03;
      pre.push(buf); preMs += ms;
      while (preMs > PRE_ROLL_MS && pre.length > 1) { pre.shift(); preMs -= ms; }
      loudRun = loud ? loudRun + 1 : 0;
      if (loudRun >= START_FRAMES) {
        inSpeech = true;
        chunks = pre.slice();
        pre = []; preMs = 0;
        speechMs = loudRun * ms;
        silenceMs = 0;
      }
      return;
    }

    chunks.push(buf);
    if (loud) { speechMs += ms; silenceMs = 0; } else { silenceMs += ms; }
    const total = chunks.length * ms;
    if (silenceMs >= END_SILENCE_MS || total >= MAX_UTTERANCE_MS) finish();
  }

  async function open() {
    if (stream) return;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
    } catch (e) {
      onError("마이크를 쓸 수 없어요. 마이크 권한과 연결을 확인해 주세요.");
      onEvent(`getUserMedia failed: ${String(e)}`);
      stream = null;
      setTimeout(() => { if (running) open(); }, 3000);
      return;
    }
    ctx = new AudioContext();
    rate = ctx.sampleRate;
    source = ctx.createMediaStreamSource(stream);
    node = ctx.createScriptProcessor(FRAME, 1, 1);
    node.onaudioprocess = (ev) => {
      // Copy: the browser reuses the buffer.
      onBlock(new Float32Array(ev.inputBuffer.getChannelData(0)));
    };
    source.connect(node);
    // A ScriptProcessor only runs when connected to the output; it writes silence.
    node.connect(ctx.destination);
    if (ctx.state === "suspended") {
      const resume = () => { ctx?.resume(); };
      document.addEventListener("click", resume, { once: true });
      document.addEventListener("keydown", resume, { once: true });
    }
    onEvent(`local mic open at ${rate} Hz`);
    onEvent("listening");
  }

  function close() {
    node?.disconnect(); source?.disconnect();
    stream?.getTracks().forEach((t) => t.stop());
    ctx?.close().catch(() => {});
    node = null; source = null; stream = null; ctx = null;
    reset();
  }

  return {
    start() { running = true; paused = false; open(); },
    stop() { running = false; close(); },
    pause() { paused = true; reset(); },
    resume() { paused = false; ctx?.resume().catch(() => {}); },
    restart(_reason: string) {
      // The "deaf" watchdog was built for Chrome's recogniser and fires while
      // a long sentence is still being recorded here. Never throw that away:
      // just make sure the audio context is running.
      ctx?.resume().catch(() => {});
    },
  };
}

/** Mix the blocks, resample to 16 kHz (linear), and convert to 16-bit PCM. */
function toPcm16(parts: Float32Array[], rate: number): Int16Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const all = new Float32Array(n);
  let o = 0;
  for (const p of parts) { all.set(p, o); o += p.length; }
  const ratio = rate / TARGET_RATE;
  const outLen = Math.floor(all.length / ratio);
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const x = i * ratio;
    const i0 = Math.floor(x);
    const i1 = Math.min(i0 + 1, all.length - 1);
    const v = all[i0] + (all[i1] - all[i0]) * (x - i0);
    out[i] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
  }
  return out;
}

function base64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let s = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    s += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(s);
}
