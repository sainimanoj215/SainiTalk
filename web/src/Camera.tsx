import { useEffect, useRef, useState } from "react";
import { mdiCameraFlip, mdiClose, mdiImageMultiple, mdiSend } from "@mdi/js";
import { clock } from "./media";
import { typeOf } from "./outbox";
import { say } from "./store";
import { Icon, IconButton, Spinner } from "./ui";
import { busy } from "./update";

const MAX_VIDEO = 120_000; // at 2.5 Mbit/s well below the 50 MB a file may have
const videoType = () => ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4", "video/webm"].find((t) => MediaRecorder.isTypeSupported(t));

/** Tap for a photo, hold for a video, or pick from the gallery. Web pages can't list the phone's pictures themselves: the phone's own picker does. */
export function Camera({ onSend, onClose }: { onSend: (files: File[]) => void; onClose: () => void }) {
  const [front, setFront] = useState(false), [ready, setReady] = useState(false), [problem, setProblem] = useState(""), [again, setAgain] = useState(0);
  const [chosen, setChosen] = useState<{ file: File; url: string }[]>([]), [ms, setMs] = useState<number>();
  const video = useRef<HTMLVideoElement>(null), stream = useRef<MediaStream>(undefined), gallery = useRef<HTMLInputElement>(null);
  const rec = useRef<{ r: MediaRecorder; mic?: MediaStreamTrack }>(undefined), holding = useRef(false), timer = useRef(0), starting = useRef(false);

  useEffect(() => { busy.add("camera"); return () => { busy.delete("camera"); }; }, []);
  const urls = useRef<string[]>([]);
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);
  const add = (files: File[]) => setChosen((l) => [...l, ...files.map((file) => { const url = URL.createObjectURL(file); urls.current.push(url); return { file, url }; })]);

  const showing = !chosen.length; // the camera is off while looking at what was taken
  useEffect(() => {
    if (!showing) return;
    let closed = false, mine: MediaStream | undefined;
    setReady(false); setProblem("");
    void (async () => {
      try {
        mine = await navigator.mediaDevices.getUserMedia({ video: { facingMode: front ? "user" : "environment", width: { ideal: 1920 }, height: { ideal: 1080 } } });
        if (closed) return mine.getTracks().forEach((t) => t.stop());
        stream.current = mine;
        video.current!.srcObject = mine;
        await video.current!.play().catch(() => {});
        if (!closed) setReady(true);
      } catch (e) {
        console.warn("camera", e);
        if (!closed) setProblem((e as Error).name === "NotAllowedError" ? "Allow the camera to take photos. You can still choose from the gallery." : "Couldn't open the camera. You can still choose from the gallery.");
      }
    })();
    return () => { closed = true; clearTimeout(timer.current); if (rec.current) { rec.current.r.onstop = null; endRecording(); } mine?.getTracks().forEach((t) => t.stop()); };
  }, [front, showing, again]);
  // Phones stop the camera while the app is in the background.
  useEffect(() => {
    const f = () => { if (!document.hidden && stream.current?.getTracks().some((t) => t.readyState === "ended")) setAgain((n) => n + 1); };
    document.addEventListener("visibilitychange", f);
    return () => document.removeEventListener("visibilitychange", f);
  }, []);

  const photo = () => {
    const v = video.current;
    if (!ready || !v?.videoWidth) return;
    const c = document.createElement("canvas"), g = c.getContext("2d")!;
    c.width = v.videoWidth; c.height = v.videoHeight;
    if (front) { g.translate(c.width, 0); g.scale(-1, 1); } // as seen on screen
    g.drawImage(v, 0, 0);
    c.toBlob((b) => (b ? add([new File([b], `photo-${Date.now()}.jpg`, { type: "image/jpeg" })]) : say("Couldn't take the photo")), "image/jpeg", 0.9);
  };
  const record = async () => {
    if (!ready || rec.current || starting.current) return;
    starting.current = true;
    const mic = await navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => s.getAudioTracks()[0], () => undefined);
    starting.current = false;
    const picture = stream.current?.getVideoTracks()[0];
    if (!holding.current || picture?.readyState !== "live") { mic?.stop(); return say("Hold the button to record a video"); }
    try {
      const r = new MediaRecorder(new MediaStream([picture, ...(mic ? [mic] : [])]), { mimeType: videoType(), videoBitsPerSecond: 2_500_000 }), parts: Blob[] = [], from = Date.now();
      r.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
      r.onstop = () => {
        const type = r.mimeType.split(";")[0] || "video/webm";
        if (Date.now() - from < 700 || !parts.length) return say("Hold the button to record a video");
        add([new File(parts, `video-${from}.${type === "video/mp4" ? "mp4" : "webm"}`, { type })]);
      };
      rec.current = { r, mic };
      r.start();
      setMs(0);
      if (!mic) say("Recording without sound: the microphone isn't allowed");
    } catch (e) { console.warn("record", e); mic?.stop(); say("Couldn't record a video"); }
  };
  function endRecording() {
    const c = rec.current;
    rec.current = undefined;
    setMs(undefined);
    if (c?.r.state === "recording") c.r.stop();
    c?.mic?.stop();
  }
  const recording = ms !== undefined;
  useEffect(() => {
    if (!recording) return;
    const from = Date.now(), t = setInterval(() => { const n = Date.now() - from; setMs(n); if (n > MAX_VIDEO) endRecording(); }, 200);
    return () => clearInterval(t);
  }, [recording]);

  const press = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    holding.current = true;
    timer.current = window.setTimeout(() => { timer.current = 0; void record(); }, 350);
  };
  const release = (take: boolean) => {
    if (!holding.current) return;
    holding.current = false;
    if (timer.current) { clearTimeout(timer.current); timer.current = 0; if (take) photo(); } else if (rec.current) endRecording();
  };
  const last = chosen[chosen.length - 1];
  return (
    <div className="viewer camera" role="dialog" aria-label="Camera" onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
      <IconButton icon={mdiClose} label="Close camera" onClick={onClose} className="viewer-close" />
      {showing ? <>
        <video ref={video} className={front ? "mirror" : ""} muted playsInline autoPlay />
        {problem ? <p className="camera-note">{problem}</p> : !ready && <div className="camera-note"><Spinner /></div>}
        {recording && <span className="camera-time"><i />{clock(ms)}</span>}
        <div className="camera-bar">
          <IconButton icon={mdiImageMultiple} label="Gallery" onClick={() => gallery.current?.click()} disabled={recording} />
          <button className={"shutter" + (recording ? " on" : "")} aria-label="Take photo, hold for video" disabled={!ready} onPointerDown={press} onPointerUp={() => release(true)} onPointerCancel={() => release(false)}
            onContextMenu={(e) => e.preventDefault()} onClick={(e) => { if (!e.detail) photo(); /* from the keyboard */ }} />
          <IconButton icon={mdiCameraFlip} label="Switch camera" onClick={() => setFront(!front)} disabled={recording} />
          <small>{recording ? "Let go to stop" : "Tap for a photo, hold for a video"}</small>
        </div>
      </> : <>
        {typeOf(last.file) === "video" ? <video key={last.url} src={last.url} controls playsInline /> : <img src={last.url} alt="Chosen photo" />}
        <div className="camera-bar chosen">
          {chosen.length > 1 && <div className="camera-strip">{chosen.map((c) => (
            <button key={c.url} aria-label={`Remove ${c.file.name}`} onClick={() => setChosen((l) => l.filter((x) => x !== c))}>
              {typeOf(c.file) === "video" ? <video src={c.url} muted playsInline preload="metadata" /> : <img src={c.url} alt="" />}<i><Icon path={mdiClose} size={14} /></i>
            </button>))}</div>}
          <button className="text" onClick={() => setChosen([])}>Start again</button>
          <IconButton icon={mdiImageMultiple} label="Add from gallery" onClick={() => gallery.current?.click()} />
          <button className="send" aria-label={`Send ${chosen.length}`} onClick={() => { onSend(chosen.map((c) => c.file)); onClose(); }}><Icon path={mdiSend} /></button>
        </div>
      </>}
      <input ref={gallery} type="file" accept="image/*,video/*" multiple hidden onChange={(e) => { add([...(e.target.files ?? [])]); e.target.value = ""; }} />
    </div>
  );
}
