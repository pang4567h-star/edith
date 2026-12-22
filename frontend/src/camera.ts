/** The user's webcam: which one, shared by the holo desk and hand control. */

const CAMERA_KEY = "edith.camera";
// Capture cards and virtual cameras list themselves as cameras too.
const NOT_A_WEBCAM = /streamline|capture|virtual|obs|ndi/i;

export async function cameras(): Promise<MediaDeviceInfo[]> {
  return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
}

export function rememberCamera(id: string) { localStorage.setItem(CAMERA_KEY, id); }

export async function pickCamera(): Promise<string | undefined> {
  let list = await cameras();
  if (list.length && !list[0].label) {
    // Names are withheld until a camera has been allowed once.
    const probe = await navigator.mediaDevices.getUserMedia({ video: true });
    probe.getTracks().forEach((t) => t.stop());
    list = await cameras();
  }
  const saved = localStorage.getItem(CAMERA_KEY);
  return (list.find((d) => d.deviceId === saved)
    ?? list.find((d) => !NOT_A_WEBCAM.test(d.label)) ?? list[0])?.deviceId;
}
