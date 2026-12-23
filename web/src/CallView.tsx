import { useEffect, useRef, useState } from "react";
import { mdiCameraFlip, mdiChevronDown, mdiMicrophone, mdiMicrophoneOff, mdiAlarmLight, mdiPhone, mdiPhoneHangup, mdiVideo, mdiVideoOff, mdiVolumeHigh } from "@mdi/js";
import { active, decline, end, flip, followCalls, pickUp, ringing, sendSiren, setBig, setCam, setMic, setWhere, siren, startCall, stopSiren, wakeSiren, whoToCall } from "./calls";
import { uid } from "./firebase";
import { native } from "./native";
import { clock } from "./media";
import { groupOf } from "./groups";
import { type Member } from "./model";
import { say, useStore } from "./store";
import { Avatar, Icon, IconButton, Spinner } from "./ui";

function Timer({ since }: { since: number }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  return <>{clock(Date.now() - since)}</>;
}
const Status = () => { const a = useStore(active)!; return a.phase === "on" ? (a.linked ? <Timer since={a.since} /> : <>Reconnecting…</>) : <>{a.phase === "ringing" ? "Ringing…" : "Connecting…"}</>; };

function Stream({ stream, muted = true, mirror }: { stream: MediaStream; muted?: boolean; mirror?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => { ref.current!.srcObject = stream; void ref.current!.play().catch(() => {}); }, [stream]);
  return <video ref={ref} muted={muted} playsInline autoPlay className={mirror ? "mirror" : ""} />;
}
/** Kept apart from the pictures, so the sound goes on while the call is small. */
function Sound({ stream }: { stream: MediaStream }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => { ref.current!.srcObject = stream; void ref.current!.play().catch((e) => console.warn("sound", e)); }, [stream]);
  return <audio ref={ref} autoPlay />;
}

/** Over everything while a call rings or is open. */
export function Calls() {
  useEffect(() => followCalls(), []);
  const s = useStore(siren);
  return <><Current />{s && (
    <div className="call siren" role="alertdialog" aria-label="Siren" onPointerDown={wakeSiren}>
      <div className="call-who"><Icon path={mdiAlarmLight} size={120} /><h1>{s.name}</h1><p>is sounding the siren on your phone · {groupOf(s.group)?.name}</p></div>
      <div className="call-buttons"><button className="stop" autoFocus onClick={() => stopSiren()}>Stop</button></div>
    </div>
  )}</>;
}
function Current() {
  const a = useStore(active), r = useStore(ringing);
  if (!a && r) return (
    <div className="call" role="dialog" aria-label="Incoming call">
      <div className="call-who"><Avatar name={r.name} size={110} id={r.from} /><h1>{r.name}</h1><p>Incoming {r.video ? "video call" : "voice call"} · {groupOf(r.group)?.name}</p></div>
      <div className="call-buttons far">
        <span><button className="round red" aria-label="Decline" onClick={() => decline(r)}><Icon path={mdiPhoneHangup} size={30} /></button>Decline</span>
        <span><button className="round green" aria-label="Answer" onClick={() => void pickUp(r)}><Icon path={r.video ? mdiVideo : mdiPhone} size={30} /></button>Answer</span>
      </div>
    </div>
  );
  if (!a) return null;
  const seen = (s?: MediaStream) => !!s?.getVideoTracks().some((t) => t.readyState === "live");
  const mine = a.call.from === uid(), name = mine ? a.call.toName : a.call.name, theirs = a.linked && seen(a.remote);
  return (
    <>
      {a.remote && <Sound stream={a.remote} />}
      {a.big && (
        <div className="call" role="dialog" aria-label="Call">
          {theirs ? <div className="call-video"><Stream stream={a.remote!} /></div> : a.cam && seen(a.local) && <div className="call-video dimmed"><Stream stream={a.local!} mirror={a.front} /></div>}
          <header><IconButton icon={mdiChevronDown} label="Back to the chats" onClick={() => setBig(false)} />{theirs && <span><b>{name}</b><small><Status /></small></span>}</header>
          <div className="call-who">{!theirs && <><Avatar name={name} size={110} id={mine ? a.call.to : a.call.from} /><h1>{name}</h1><p><Status /></p></>}</div>
          {theirs && a.cam && seen(a.local) && <div className="call-me"><Stream stream={a.local!} mirror={a.front} /></div>}
          <div className="call-buttons">
            <button className={"round" + (a.mic ? "" : " off")} aria-label={a.mic ? "Mute" : "Unmute"} onClick={() => setMic(!a.mic)}><Icon path={a.mic ? mdiMicrophone : mdiMicrophoneOff} /></button>
            {native?.speaker && !a.call.video && <button className={"round" + (a.where === "loud" ? " chosen" : "")} aria-label="Speaker" aria-pressed={a.where === "loud"} onClick={() => setWhere(a.where === "loud" ? "ear" : "loud")}><Icon path={mdiVolumeHigh} /></button>}
            {a.call.video && seen(a.local) && <>
              <button className={"round" + (a.cam ? "" : " off")} aria-label={a.cam ? "Camera off" : "Camera on"} onClick={() => setCam(!a.cam)}><Icon path={a.cam ? mdiVideo : mdiVideoOff} /></button>
              <button className="round" aria-label="Switch camera" disabled={!a.cam} onClick={() => void flip()}><Icon path={mdiCameraFlip} /></button>
            </>}
            <button className="round red" aria-label="Hang up" onClick={() => end()}><Icon path={mdiPhoneHangup} size={30} /></button>
          </div>
        </div>
      )}
    </>
  );
}

/** Under the title of the list and of a chat while I'm in a call: back to it. */
export function CallBar() {
  return useStore(active) ? <button className="call-bar" onClick={() => setBig(true)}><Icon path={mdiPhone} size={18} />Tap to return to the call · <Status /></button> : null;
}

/** The buttons at the top of a chat. A call or siren is always with one person of the group: ask which. */
export function CallButtons({ group }: { group: string }) {
  const [what, setWhat] = useState<"Video call" | "Voice call" | "Siren">(), [list, setList] = useState<Member[]>();
  const ask = (w: typeof what) => {
    if (active.value && w !== "Siren") return setBig(true);
    setWhat(w); setList(undefined);
    whoToCall(group).then(setList, () => { setWhat(undefined); say("Couldn't load the members"); });
  };
  const ring = (to: Member) => { setWhat(undefined); void (what === "Siren" ? sendSiren(group, to) : startCall(group, what === "Video call", to)); };
  return (
    <>
      <IconButton icon={mdiVideo} label="Video call" onClick={() => ask("Video call")} /><IconButton icon={mdiPhone} label="Voice call" onClick={() => ask("Voice call")} /><IconButton icon={mdiAlarmLight} label="Siren" onClick={() => ask("Siren")} />
      {what && (
        <div className="overlay dim" onClick={() => setWhat(undefined)} onKeyDown={(e) => { if (e.key === "Escape") setWhat(undefined); }}>
          <div className="sheet who-to-call" role="dialog" aria-label="Whom to call" onClick={(e) => e.stopPropagation()}>
            <h2>{what}</h2>{what === "Siren" && <p className="note">Sounds loudly on the phone of the person you choose for 10 seconds, or until they stop it.</p>}
            {!list ? <div className="center small"><Spinner /></div> : !list.length ? <p className="note">Nobody else is in {groupOf(group)?.name} yet.</p> : (
              list.map((m) => <button key={m.id} className="act" onClick={() => ring(m)}><Avatar name={m.name} size={40} id={m.id} />{m.name}</button>)
            )}
          </div>
        </div>
      )}
    </>
  );
}
