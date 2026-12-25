/**
 * The holo desk: the webcam filling the screen as a mirror, with EDITH's
 * instruments over it. Things held up to the camera are scanned onto a shelf,
 * and what EDITH designs from them turns in the middle as a 3D model.
 *
 * The camera runs only while the desk is open and on screen, or for the
 * second it takes to answer one request for a picture. Names and notes come
 * from the brain, so they go in as textContent.
 */

import * as THREE from "three";
import { cameras, pickCamera, rememberCamera } from "./camera";

export interface Part {
  shape: "box" | "cylinder" | "cone" | "sphere" | "torus";
  size: number[];
  position: number[];
  rotation: number[];
  colour: string;
  opacity: number;
}
export interface Card { name: string; detail: string; box: number[] | null; search?: boolean; }
export interface Article { title: string; text: string[]; facts: string[]; sources: string[]; }
export interface Model { name: string; tagline: string; notes: string[]; parts: Part[]; }

function el(tag: string, cls: string, text = ""): HTMLElement {
  const e = document.createElement(tag);
  e.className = cls;
  if (text) e.textContent = text;
  return e;
}

export function createHoloDesk(onError: (msg: string) => void, onOpen: () => void) {
  const root = el("div", "holo");
  root.id = "holo";
  root.hidden = true;
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  const reticle = el("div", "holo-reticle");
  const title = el("div", "holo-title", "HOLO DESK");
  const cam = document.createElement("button");
  cam.className = "holo-cam";
  cam.title = "다른 카메라로 바꾸기";
  const stage = document.createElement("canvas");
  stage.className = "holo-stage";
  const info = el("div", "holo-info");
  info.hidden = true;
  const shelf = el("div", "holo-shelf");
  root.append(video, reticle, stage, title, cam, info, shelf);
  document.body.append(root);

  let open = false;
  let visible = true;
  let stream: MediaStream | null = null;
  let starting: Promise<void> | null = null;
  let lastShot: HTMLCanvasElement | null = null;
  let scans = 0;

  // ── camera ──────────────────────────────────────────────────────────
  function start(): Promise<void> {
    if (stream) return Promise.resolve();
    starting ??= (async () => {
      const id = await pickCamera();
      stream = await navigator.mediaDevices.getUserMedia({
        video: { deviceId: id ? { exact: id } : undefined, width: { ideal: 1920 }, height: { ideal: 1080 } },
      });
      cam.textContent = `● CAM · ${stream.getVideoTracks()[0]?.label.replace(/\s*\([0-9a-f:]+\)$/i, "") || "camera"}`;
      video.srcObject = stream;
      await video.play();
    })().finally(() => { starting = null; });
    return starting;
  }

  function stop() {
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
  }

  // On only while the desk is open and actually on screen.
  async function sync() {
    root.hidden = !open;
    document.documentElement.classList.toggle("holo-open", open);
    onOpen();
    if (!open || !visible) { stop(); return; }
    try {
      await start();
      if (!open || !visible) stop();      // closed while the camera was waking
    } catch (e) {
      onError("카메라를 열 수 없어요. 다른 프로그램이 쓰고 있는지 확인해 주세요.");
      console.warn("[holo] camera", e);
    }
  }

  cam.addEventListener("click", async (e) => {
    e.stopPropagation();
    const list = await cameras();
    const now = stream?.getVideoTracks()[0]?.getSettings().deviceId;
    const next = list[(list.findIndex((d) => d.deviceId === now) + 1) % list.length];
    if (!next) return;
    rememberCamera(next.deviceId);
    stop();
    sync();
  });

  /** One frame as JPEG base64, un-mirrored. Opens the camera if it must. */
  async function shot(): Promise<string> {
    const borrowed = !stream;
    await start();
    if (borrowed) await new Promise((r) => setTimeout(r, 900));   // let the exposure settle
    root.classList.remove("scanning");
    void root.offsetWidth;                                        // restart the sweep
    root.classList.add("scanning");
    setTimeout(() => root.classList.remove("scanning"), 1600);
    const k = Math.min(1, 1280 / video.videoWidth);
    const c = document.createElement("canvas");
    c.width = Math.round(video.videoWidth * k);
    c.height = Math.round(video.videoHeight * k);
    c.getContext("2d")!.drawImage(video, 0, 0, c.width, c.height);
    lastShot = c;
    if (borrowed && !(open && visible)) stop();
    return c.toDataURL("image/jpeg", 0.85).split(",")[1];
  }

  // ── the shelf of scans ──────────────────────────────────────────────
  function crop(box: number[] | null): HTMLCanvasElement {
    const src = lastShot!;
    // Without a box, the middle of the frame, where things are held up.
    const [x0, y0, x1, y1] = box ?? [0.3, 0.2, 0.7, 0.8];
    const w = Math.max(8, (x1 - x0) * src.width), h = Math.max(8, (y1 - y0) * src.height);
    const c = document.createElement("canvas");
    const k = 260 / Math.max(w, h);
    c.width = Math.round(w * k);
    c.height = Math.round(h * k);
    c.getContext("2d")!.drawImage(src, x0 * src.width, y0 * src.height, w, h, 0, 0, c.width, c.height);
    return c;
  }

  // ── what was found out about a scan ─────────────────────────────────
  let searching = 0;
  function article(a: Article) {
    clearTimeout(searching);
    clearModel();
    info.replaceChildren(el("div", "holo-tag", "SEARCH RESULT"), el("div", "holo-name", a.title),
                         ...a.facts.map((f) => el("div", "holo-note", f)),
                         ...a.text.map((t) => el("p", "holo-text", t)),
                         ...(a.sources.length ? [el("div", "holo-tag", `출처 · ${a.sources.join(", ")}`)] : []));
    info.classList.add("article");
    info.scrollTop = 0;
    info.hidden = false;
  }

  function lookingUp(name: string) {
    clearTimeout(searching);
    clearModel();
    info.replaceChildren(el("div", "holo-tag holo-busy", "SEARCHING…"), el("div", "holo-name", name));
    info.classList.add("article");
    info.hidden = false;
    // The answer may never come (he interrupted, or nothing was found).
    searching = window.setTimeout(() => { info.hidden = true; }, 60_000);
  }

  function card({ name, detail, box, search }: Card) {
    if (search) lookingUp(name);
    scans++;
    const item = el("div", "holo-card");
    if (lastShot) item.append(crop(box));
    item.append(el("div", "holo-tag", `SCAN ${String(scans).padStart(2, "0")}`),
                el("div", "holo-name", name), el("div", "holo-detail", detail));
    shelf.append(item);
    while (shelf.children.length > 5) shelf.firstElementChild!.remove();
  }

  // ── the model ───────────────────────────────────────────────────────
  let renderer: THREE.WebGLRenderer | null = null;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 1000);
  const turntable = new THREE.Group();
  scene.add(turntable, new THREE.HemisphereLight(0xcfefff, 0x203040, 1.6));
  const key = new THREE.DirectionalLight(0xffffff, 2.4);
  key.position.set(3, 5, 4);
  scene.add(key);
  let builtAt = 0;
  let spin = 0, tilt = 0.25, dragging = false;

  function geometry(p: Part): THREE.BufferGeometry {
    const [a, b = a, c = a] = p.size;
    switch (p.shape) {
      case "box": return new THREE.BoxGeometry(a, b, c);
      case "cylinder": return new THREE.CylinderGeometry(a, b, c, 64);
      case "cone": return new THREE.ConeGeometry(a, b, 64);
      case "sphere": return new THREE.SphereGeometry(a, 48, 32);
      case "torus": return new THREE.TorusGeometry(a, b, 24, 72);
    }
  }

  function clearModel() {
    turntable.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose();
    });
    turntable.clear();
    info.hidden = true;
    stage.hidden = true;
  }

  function build(model: Model) {
    clearModel();
    const body = new THREE.Group();
    for (const p of model.parts) {
      const geo = geometry(p);
      const solid = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
        color: p.colour, metalness: 0.25, roughness: 0.45, transparent: true, opacity: 0,
      }));
      solid.userData.opacity = p.opacity;
      const wire = new THREE.LineSegments(new THREE.WireframeGeometry(geo),
        new THREE.LineBasicMaterial({ color: 0x5fe0ff, transparent: true, opacity: 0.35 }));
      wire.userData.wire = true;
      const part = new THREE.Group();
      part.position.fromArray(p.position);
      part.rotation.set(...(p.rotation.map((d) => (d * Math.PI) / 180) as [number, number, number]));
      part.add(solid, wire);
      body.add(part);
    }
    // Whatever units it was described in, it fills the stage.
    const bounds = new THREE.Box3().setFromObject(body);
    const size = bounds.getSize(new THREE.Vector3()).length() || 1;
    body.position.copy(bounds.getCenter(new THREE.Vector3())).multiplyScalar(-1);
    const fit = new THREE.Group();
    fit.scale.setScalar(2 / size);
    fit.add(body);
    turntable.add(fit);
    camera.position.set(0, 0, 4);

    clearTimeout(searching);
    info.classList.remove("article");
    info.replaceChildren(el("div", "holo-tag", "PROTOTYPE"), el("div", "holo-name", model.name),
                         el("div", "holo-detail", model.tagline),
                         ...model.notes.map((n) => el("div", "holo-note", n)));
    info.hidden = false;
    stage.hidden = false;
    // The scans it came from fly together as it forms.
    shelf.classList.remove("merging");
    void shelf.offsetWidth;
    shelf.classList.add("merging");
    setTimeout(() => shelf.classList.remove("merging"), 1200);
    renderer ??= new THREE.WebGLRenderer({ canvas: stage, alpha: true, antialias: true });
    if (!builtAt) requestAnimationFrame(frame);
    builtAt = performance.now();
  }

  function frame(ms: number) {
    if (!renderer || !turntable.children.length || !open) { builtAt = 0; return; }
    requestAnimationFrame(frame);
    if (!visible) return;
    const w = stage.clientWidth, h = stage.clientHeight;
    const px = Math.min(devicePixelRatio, 2);
    if (stage.width !== Math.round(w * px) || stage.height !== Math.round(h * px)) {
      renderer.setPixelRatio(px);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
    // Wireframe first, then the surface fades in over it.
    const t = (ms - builtAt) / 1000;
    const solid = Math.max(0, Math.min(1, (t - 0.9) / 0.9));
    turntable.scale.setScalar(Math.min(1, 0.2 + t * 1.2));
    turntable.traverse((o) => {
      const mat = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (mat) mat.opacity = o.userData.wire ? 0.4 * (1 - solid) : solid * o.userData.opacity;
    });
    if (!dragging) spin += 0.008;
    turntable.rotation.set(tilt, spin, 0);
    renderer.render(scene, camera);
  }

  stage.addEventListener("pointerdown", (e) => { dragging = true; stage.setPointerCapture(e.pointerId); });
  stage.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    spin += e.movementX * 0.01;
    tilt = Math.max(-1.2, Math.min(1.2, tilt + e.movementY * 0.01));
  });
  for (const ev of ["pointerup", "pointercancel"]) stage.addEventListener(ev, () => { dragging = false; });

  function clear() {
    clearTimeout(searching);
    clearModel();
    shelf.replaceChildren();
    scans = 0;
  }
  clearModel();

  return {
    isOpen: () => open,
    open() { open = true; return sync(); },
    close() { open = false; clear(); return sync(); },
    /** Off screen (the overlay): the camera goes off, the desk is kept. */
    setVisible(on: boolean) {
      visible = on;
      if (open) {
        sync();
        if (on && turntable.children.length && !builtAt) { builtAt = performance.now(); requestAnimationFrame(frame); }
      }
    },
    shot, card, article, build, clear,
  };
}
