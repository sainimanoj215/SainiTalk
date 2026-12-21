/** Smaller copy of a photo: at most [max] pixels on the long side, JPEG. */
export async function shrink(file: Blob, max = 1600): Promise<{ blob: Blob; width: number; height: number }> {
  const img = await createImageBitmap(file, { imageOrientation: "from-image" });
  const k = Math.min(1, max / Math.max(img.width, img.height));
  const width = Math.round(img.width * k), height = Math.round(img.height * k);
  const blob = await draw(img, width, height, 0.85);
  img.close();
  return { blob, width, height };
}

async function draw(src: CanvasImageSource, width: number, height: number, quality: number): Promise<Blob> {
  const c = document.createElement("canvas");
  c.width = width; c.height = height;
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff"; g.fillRect(0, 0, width, height); // see-through pictures become white, not black
  g.drawImage(src, 0, 0, width, height);
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("Can't read this picture"))), "image/jpeg", quality));
}

const event = (el: HTMLElement, name: string, ms = 8000) => new Promise<void>((ok, no) => {
  el.addEventListener(name, () => ok(), { once: true });
  el.addEventListener("error", () => no(new Error("Can't read this file")), { once: true });
  setTimeout(() => no(new Error("Can't read this file")), ms);
});

/** Length and size of a video and a picture from its start. */
export async function videoInfo(file: Blob) {
  const v = document.createElement("video");
  v.muted = true; v.playsInline = true; v.preload = "auto"; v.src = URL.createObjectURL(file);
  try {
    await event(v, "loadeddata");
    const seeked = event(v, "seeked");
    v.currentTime = Math.min(0.1, (v.duration || 1) / 2);
    await seeked;
    const k = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight));
    const thumb = await draw(v, Math.round(v.videoWidth * k), Math.round(v.videoHeight * k), 0.8);
    return { durationMs: isFinite(v.duration) ? v.duration * 1000 : 0, width: v.videoWidth, height: v.videoHeight, thumb };
  } finally { URL.revokeObjectURL(v.src); }
}

/** Voice notes. MP4/AAC where the browser can, because every phone plays it; WebM otherwise. */
export class Recorder {
  private rec?: MediaRecorder;
  private parts: Blob[] = [];
  private started = 0;
  get ms() { return this.started ? Date.now() - this.started : 0; }

  async start() {
    const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
    const type = ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm;codecs=opus", "audio/webm"].find((t) => MediaRecorder.isTypeSupported(t));
    this.parts = [];
    this.rec = new MediaRecorder(mic, { mimeType: type, audioBitsPerSecond: 64_000 });
    this.rec.ondataavailable = (e) => { if (e.data.size) this.parts.push(e.data); };
    this.rec.start();
    this.started = Date.now();
  }

  /** The recording, or undefined if it is shorter than a second. */
  async stop(): Promise<{ blob: Blob; durationMs: number; ext: string } | undefined> {
    const rec = this.rec, durationMs = this.ms;
    if (!rec) return undefined;
    this.rec = undefined; this.started = 0;
    await new Promise<void>((r) => { rec.onstop = () => r(); rec.stop(); });
    rec.stream.getTracks().forEach((t) => t.stop());
    if (durationMs < 1000 || !this.parts.length) return undefined;
    const mime = rec.mimeType.split(";")[0] || "audio/webm";
    return { blob: new Blob(this.parts, { type: mime }), durationMs, ext: mime === "audio/mp4" ? "m4a" : "webm" };
  }
}

export const size = (b: number) => (b >= 1048576 ? (b / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(b / 1024)) + " KB");
export const clock = (ms: number) => {
  const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return (h ? `${h}:${String(m).padStart(2, "0")}` : `${m}`) + ":" + String(s % 60).padStart(2, "0");
};
