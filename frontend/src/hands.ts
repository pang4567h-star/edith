/**
 * Moving the panels by hand: hold a hand up to the webcam, pinch thumb and
 * finger over a panel, carry it, let go.
 *
 * The hands are found by MediaPipe on this PC, from files served with the
 * page; no picture leaves it. The camera runs only while hand control is on
 * and the full screen is showing, and it is off again each time EDITH starts.
 */

/// <reference types="vite/client" />
import { HandLandmarker, type NormalizedLandmark } from "@mediapipe/tasks-vision";
import loaderUrl from "@mediapipe/tasks-vision/vision_wasm_internal.js?url";
import binaryUrl from "@mediapipe/tasks-vision/vision_wasm_internal.wasm?url";
import { pickCamera } from "./camera";
import { panelAt, movePanel, type Grab } from "./panels";

const FRAME_MS = 33;
const LOST_MS = 350;                 // a hand may flicker out this long and keep its grip
const PINCH_ON = 0.36, PINCH_OFF = 0.55;   // thumb to finger, in palm widths
const MARGIN = 0.16;                 // the camera's edges are out of comfortable reach
const BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];

interface Hand { x: number; y: number; pinched: boolean; seen: number; grab: Grab | null; points: number[][]; }

export function createHands(onError: (msg: string) => void, onActivity: () => void, onChange: (on: boolean) => void) {
  const view = document.createElement("canvas");
  view.id = "hands-view";
  view.hidden = true;
  const chip = document.createElement("div");
  chip.id = "hands-chip";
  chip.hidden = true;
  chip.textContent = "● CAM · 엄지와 검지로 패널을 집어서 옮겨 보세요";
  document.body.append(view, chip);
  const pen = view.getContext("2d")!;
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;

  let on = false, visible = true;
  let finder: Promise<HandLandmarker> | null = null;
  let stream: MediaStream | null = null;
  let turn = 0;                      // bumped by every start and stop
  const hands = new Map<string, Hand>();

  function load(): Promise<HandLandmarker> {
    finder ??= (async () => {
      const files = { wasmLoaderPath: loaderUrl, wasmBinaryPath: binaryUrl };
      const make = (delegate: "GPU" | "CPU") => HandLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath: "/models/hand_landmarker.task", delegate },
        runningMode: "VIDEO", numHands: 2,
      });
      try { return await make("GPU"); } catch { return await make("CPU"); }
    })();
    finder.catch(() => { finder = null; });      // tried afresh next time
    return finder;
  }

  function drop(hand: Hand) {
    hand.grab?.panel.classList.remove("held");
    hand.grab?.done();
    hand.grab = null;
  }

  function stop() {
    turn++;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    hands.forEach(drop);
    hands.clear();
    view.hidden = chip.hidden = true;
  }

  async function sync() {
    if (!on || !visible) { stop(); return; }
    if (stream) return;
    const mine = ++turn;
    try {
      const [landmarker, id] = await Promise.all([load(), pickCamera()]);
      if (mine !== turn) return;
      const got = await navigator.mediaDevices.getUserMedia({
        video: { deviceId: id ? { exact: id } : undefined, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
      });
      if (mine !== turn) { got.getTracks().forEach((t) => t.stop()); return; }
      stream = got;
      video.srcObject = got;
      await video.play();
      if (mine !== turn) return;
      view.hidden = chip.hidden = false;
      watch(landmarker, mine);
    } catch (e) {
      if (mine !== turn) return;
      console.warn("[hands]", e);
      set(false);
      onError("손동작을 켜지 못했어요. 카메라를 다른 프로그램이 쓰고 있는지 확인해 주세요.");
    }
  }

  function watch(landmarker: HandLandmarker, mine: number) {
    let last = 0, frame = -1;
    const step = (now: number) => {
      if (mine !== turn) return;
      requestAnimationFrame(step);
      if (now - last < FRAME_MS || video.currentTime === frame || !video.videoWidth) return;
      last = now;
      frame = video.currentTime;
      const found = landmarker.detectForVideo(video, now);
      const names = new Set<string>();
      found.landmarks.forEach((points, i) => {
        let name = found.handedness[i]?.[0]?.categoryName ?? "hand";
        if (names.has(name)) name += "2";
        names.add(name);
        follow(name, points, now);
      });
      for (const [name, hand] of hands) {
        if (now - hand.seen > LOST_MS) { drop(hand); hands.delete(name); }
      }
      draw();
    };
    requestAnimationFrame(step);
  }

  // Camera to screen: mirrored, with the middle of the picture spread over all of it.
  function toScreen(p: NormalizedLandmark): number[] {
    const wide = (v: number) => (v - MARGIN) / (1 - 2 * MARGIN);
    return [wide(1 - p.x) * innerWidth, wide(p.y) * innerHeight];
  }

  function follow(name: string, points: NormalizedLandmark[], now: number) {
    const aspect = video.videoWidth / video.videoHeight;
    const apart = (a: number, b: number) =>
      Math.hypot((points[a].x - points[b].x) * aspect, points[a].y - points[b].y);
    const gap = apart(4, 8) / Math.max(0.001, apart(5, 17), apart(0, 5) * 0.6);
    const [ax, ay] = toScreen(points[4]), [bx, by] = toScreen(points[8]);
    const x = (ax + bx) / 2, y = (ay + by) / 2;
    let hand = hands.get(name);
    if (!hand) hands.set(name, hand = { x, y, pinched: false, seen: now, grab: null, points: [] });
    // Steady when still, quick when moving.
    const k = Math.min(0.9, 0.25 + Math.hypot(x - hand.x, y - hand.y) / 160);
    hand.x += (x - hand.x) * k;
    hand.y += (y - hand.y) * k;
    hand.seen = now;
    hand.points = points.map(toScreen);
    const pinched = gap < (hand.pinched ? PINCH_OFF : PINCH_ON);
    if (pinched && !hand.pinched) {
      const taken = [...hands.values()].map((h) => h.grab?.panel);
      const panel = panelAt(hand.x, hand.y);
      if (panel && !taken.includes(panel)) {
        hand.grab = movePanel(panel, hand.x, hand.y);
        panel.classList.add("held");
      }
    }
    if (!pinched && hand.pinched) drop(hand);
    hand.pinched = pinched;
    if (hand.grab) { hand.grab.to(hand.x, hand.y); onActivity(); }
  }

  function draw() {
    if (view.width !== innerWidth || view.height !== innerHeight) { view.width = innerWidth; view.height = innerHeight; }
    pen.clearRect(0, 0, view.width, view.height);
    for (const hand of hands.values()) {
      pen.strokeStyle = "rgba(120, 220, 255, 0.55)";
      pen.shadowColor = "rgb(60, 200, 255)";
      pen.shadowBlur = 10;
      pen.lineWidth = 2;
      pen.beginPath();
      for (const [a, b] of BONES) {
        pen.moveTo(hand.points[a][0], hand.points[a][1]);
        pen.lineTo(hand.points[b][0], hand.points[b][1]);
      }
      pen.stroke();
      pen.fillStyle = "rgb(210, 245, 255)";
      for (const [x, y] of hand.points) { pen.beginPath(); pen.arc(x, y, 3, 0, 7); pen.fill(); }
      pen.strokeStyle = hand.pinched ? "rgb(255, 255, 255)" : "rgba(120, 220, 255, 0.9)";
      pen.lineWidth = hand.pinched ? 4 : 2;
      pen.beginPath();
      pen.arc(hand.x, hand.y, hand.pinched ? 12 : 22, 0, 7);
      pen.stroke();
    }
  }

  function set(next: boolean) {
    if (next === on) return;
    on = next;
    onChange(on);
    sync();
  }

  return {
    set,
    isOn: () => on,
    setVisible(v: boolean) { visible = v; sync(); },
  };
}
