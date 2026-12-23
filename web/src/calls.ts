import { collection, doc, getDocFromServer, getDocs, onSnapshot, query, serverTimestamp, setDoc, updateDoc, where, type DocumentData } from "firebase/firestore";
import { app, emulator, fs, uid } from "./firebase";
import { groupOf } from "./groups";
import { toMember, type Member } from "./model";
import { native, type Where } from "./native";
import { me } from "./session";
import { say, Store } from "./store";
import { busy } from "./update";

/**
 * Voice and video calls between two people, over WebRTC. Sound and picture go straight between the phones, or through Cloudflare's
 * relay; Firestore only introduces them. calls/{id} holds everything, so each phone follows one thing: `open` (both people while the
 * call lasts, then empty: phones listen for calls with themselves in it), `state`, the caller's `offer` and the other's `answer`,
 * each with all network addresses. After a lost connection the caller makes a new offer with the next number.
 */
type State = "ringing" | "on" | "declined" | "busy" | "ended";
interface Step { n: number; k: string; sdp: string }
export interface Call { id: string; from: string; to: string; name: string; toName: string; group: string; video: boolean; siren?: boolean; state: State; offer: Step; answer?: Step; ts: number }
export interface Active { call: Omit<Call, "offer" | "answer" | "state">; phase: "ringing" | "connecting" | "on"; since: number; linked: boolean; mic: boolean; cam: boolean; where: Where; front: boolean; big: boolean; local?: MediaStream; remote?: MediaStream }

const RING = 60_000, LOST = 40_000;
/** The call that rings here, and the one I'm in. */
export const ringing = new Store<Call | undefined>(undefined);
export const active = new Store<Active | undefined>(undefined);

const callRef = (id: string) => doc(fs, "calls", id);
const patch = (p: Partial<Active>) => { if (active.value) active.set({ ...active.value, ...p }); };
const toCall = (id: string, d: DocumentData) => ({ ...d, id, ts: d.ts?.toMillis() ?? Date.now() }) as Call;
const write = (id: string, data: object) => updateDoc(callRef(id), data).catch((e) => console.warn("call", e));

/** Android keeps the microphone and camera on behind other apps, and the call over the lock screen. */
let told = "", toldWay = "";
function tell() {
  const l = active.value?.local, s = l ? "on" : active.value || ringing.value ? "ringing" : "", video = !!l?.getVideoTracks().length;
  if (told !== s + video) { told = s + video; native?.call(s, video); }
  const way = s === "on" ? active.value!.where + !!active.value!.remote : ""; // again once the other one is heard
  if (way !== toldWay) { toldWay = way; if (way) native?.speaker?.(active.value!.where); }
}
if (native) { active.subscribe(tell); ringing.subscribe(tell); }

// ---------- Hearing about calls ----------
let calls: Call[] = [];
const seen = new Map<string, number>(); // when this device first heard of a call
export function followCalls(): () => void {
  if (native) void stillRinging();
  return onSnapshot(query(collection(fs, "calls"), where("open", "array-contains", uid())), (s) => {
    calls = s.docs.map((d) => toCall(d.id, d.data({ serverTimestamps: "estimate" })));
    for (const c of calls) if (!seen.has(c.id)) { seen.set(c.id, Date.now()); setTimeout(ring, RING); }
    ring();
    sirens();
    if (!s.metadata.fromCache || calls.length) follow();
  }, (e) => console.warn("calls", e));
}
/**
 * Android may have opened the app over the lock screen for a call that is over by now. Asks about that very call: the list above
 * can be empty at first although one rings.
 */
async function stillRinging() {
  const id = native!.ringingNow?.();
  if (id) try { if ((await getDocFromServer(callRef(id))).get("state") === "ringing") return; } catch (e) { return console.warn("call", e); }
  if (!ringing.value && !active.value) native!.call("", false);
}
let rung = "";
/** Which call rings here now, if any. */
function ring() {
  const next = calls.find((c) => !c.siren && c.to === uid() && c.state === "ringing" && c.id !== active.value?.call.id && Date.now() - seen.get(c.id)! < RING - 50 && Date.now() - c.ts < 2 * RING);
  if (next && active.value) return void write(next.id, { state: "busy" });
  if (next?.id === ringing.value?.id) return;
  ringing.set(next);
  if (rung) native?.stopRing?.(rung);
  rung = next?.id ?? "";
  if (next) { busy.add("ringing"); void ice(); if (native?.ring) native.ring(next.id, next.name, `Incoming ${next.video ? "video call" : "voice call"} · ${groupOf(next.group)?.name}`, next.group); else sound("ring"); } else { busy.delete("ringing"); if (!active.value) sound(); }
}
export function decline(c: Call) { quiet(c.id); void write(c.id, { state: "declined" }); }
/** The phone's own notification of this call isn't needed any more. */
const quiet = (id: string) => { native?.clear("call-" + id); void navigator.serviceWorker?.getRegistration().then((r) => r?.getNotifications({ tag: "call-" + id })).then((l) => l?.forEach((n) => n.close())).catch(() => {}); };

/** What the other one did in the call I'm in. */
function follow() {
  const a = active.value;
  if (!a || !announced) return;
  const c = calls.find((x) => x.id === a.call.id), caller = a.call.from === uid();
  if (!c || c.state === "ended") return end("Call ended", false);
  if (c.state === "declined") return end("Call declined", false);
  if (c.state === "busy") return end("Busy in another call", false);
  if (caller && c.answer && c.answer.n === n && pc?.signalingState === "have-local-offer") {
    if (a.phase === "ringing") { sound(); patch({ phase: "connecting" }); waiting(); }
    void pc.setRemoteDescription({ type: "answer", sdp: c.answer.sdp }).catch((e) => console.warn("answer", e));
  }
  if (!caller && c.answer && c.answer.k !== key) return end("Answered on another device", false);
  if (!caller && c.offer.n > n) void answer(c.offer);
}

// ---------- Starting, answering, hanging up ----------
export async function whoToCall(group: string): Promise<Member[]> {
  void ice();
  const s = await getDocs(query(collection(fs, "members"), where("status", "==", "approved")));
  return s.docs.map(toMember).filter((m) => m.groups.includes(group) && m.id !== uid()).sort((a, b) => a.name.localeCompare(b.name));
}
/** [key]: this device in this call. [n]: number of the connection. [announced]: the other one can know of me. */
let key = "", n = 0, announced = false, pc: RTCPeerConnection | undefined, lost = 0, slow = 0, unanswered = 0, lock: WakeLockSentinel | undefined;

export async function startCall(group: string, video: boolean, to: Member) {
  if (active.value) return say("You're already in a call");
  if (!navigator.onLine) return say("You're offline");
  const call = { id: doc(collection(fs, "calls")).id, from: uid(), to: to.id, name: me.value!.name, toName: to.name, group, video, ts: Date.now() };
  await enter(call, "ringing", async (still) => {
    const offer = await makeOffer();
    if (!offer || !still()) return;
    const { id, ts: _, ...data } = call;
    sound("wait");
    unanswered = window.setTimeout(() => { if (active.value?.phase === "ringing") end("No answer"); }, RING);
    await setDoc(callRef(id), { ...data, state: "ringing", open: [call.from, call.to], offer, ts: serverTimestamp() });
    if (!still()) return void write(id, { state: "ended", open: [] }); // hung up meanwhile
    announced = true;
    follow();
  });
}
export async function pickUp(c: Call) {
  if (active.value) return;
  quiet(c.id);
  await enter(c, "connecting", async (still) => {
    waiting();
    announced = true;
    const now = calls.find((x) => x.id === c.id);
    if (!still()) return;
    if (now?.state !== "ringing") return end("Call ended", false);
    await answer(now.offer);
  });
}
async function enter(call: Active["call"], phase: Active["phase"], go: (still: () => boolean) => Promise<void>) {
  const k = (key = crypto.randomUUID().slice(0, 8)), still = () => key === k;
  n = 0; announced = false;
  busy.add("call");
  active.set({ call, phase, since: 0, linked: false, mic: true, cam: call.video, where: call.video ? "auto" : "ear", front: true, big: true });
  if (rung) native?.stopRing?.(rung);
  rung = "";
  ringing.set(undefined); busy.delete("ringing"); sound();
  try {
    const local = await media(call.video);
    if (!still()) return local.getTracks().forEach((t) => t.stop());
    patch({ local, cam: !!local.getVideoTracks().length });
    void awake();
    await go(still);
  } catch (e) {
    console.warn("call", e);
    if (still()) end((e as Error).name === "NotAllowedError" ? `Allow the microphone${call.video ? " and camera" : ""} to call` : navigator.onLine ? "Couldn't start the call" : "You're offline");
  }
}
async function media(video: boolean) {
  const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  if (!video) return navigator.mediaDevices.getUserMedia({ audio });
  try { return await navigator.mediaDevices.getUserMedia({ audio, video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } } }); }
  catch (e) { const only = await navigator.mediaDevices.getUserMedia({ audio }).catch(() => { throw e; }); say("Your camera can't be used, so only your voice is sent"); return only; }
}
/** Leaves the call. [tell]: the other one doesn't know yet. */
export function end(why = "", tell = true) {
  const a = active.value;
  if (!a) return;
  if (tell && (announced || a.call.to === uid())) void write(a.call.id, { state: "ended", open: [] });
  key = ""; announced = false;
  clearTimeout(lost); clearTimeout(slow); clearTimeout(unanswered);
  pc?.close(); pc = undefined;
  a.local?.getTracks().forEach((t) => t.stop());
  void lock?.release().catch(() => {}); lock = undefined;
  sound();
  busy.delete("call");
  active.set(undefined);
  if (why) say(why);
}

// ---------- The connection ----------
/** Gives up when the other one can't be reached for a while. */
function waiting() { clearTimeout(lost); lost = window.setTimeout(() => end("Connection lost"), LOST); }
async function connect() {
  const k = key, servers = await ice(), a = active.value;
  if (!a?.local || key !== k) return;
  pc?.close();
  const p = (pc = new RTCPeerConnection({ iceServers: servers }));
  a.local.getTracks().forEach((t) => p.addTrack(t, a.local!));
  // Without a camera of my own I still want to see the other one.
  if (a.call.video && !a.local.getVideoTracks().length && a.call.from === uid()) p.addTransceiver("video", { direction: "recvonly" });
  const got: MediaStreamTrack[] = [];
  // A new stream each time: a player given an empty one doesn't always start when a track is added later.
  p.ontrack = (e) => { if (pc === p) { got.push(e.track); patch({ remote: new MediaStream(got) }); } };
  p.onconnectionstatechange = () => {
    if (pc !== p) return;
    clearTimeout(slow);
    const s = p.connectionState;
    if (s === "connected") { clearTimeout(lost); patch({ linked: true, phase: "on", since: active.value?.since || Date.now() }); }
    else if (s === "failed" || s === "disconnected") {
      if (active.value?.linked) { patch({ linked: false }); waiting(); }
      // For example from Wi-Fi to mobile data: the caller connects anew.
      if (a.call.from === uid()) slow = window.setTimeout(() => void again(p), s === "failed" ? 500 : 5000);
    }
  };
  return p;
}
/** Waits until the phone knows its addresses: one write instead of about ten. */
const gathered = (p: RTCPeerConnection) => new Promise<void>((ok) => {
  if (p.iceGatheringState === "complete") return ok();
  const t = setTimeout(ok, 3000);
  p.onicegatheringstatechange = () => { if (p.iceGatheringState === "complete") { clearTimeout(t); ok(); } };
});
async function makeOffer(): Promise<Step | undefined> {
  const p = await connect(), step = { n: ++n, k: key };
  if (!p) return;
  await p.setLocalDescription(await p.createOffer());
  await gathered(p);
  if (pc === p) return { ...step, sdp: p.localDescription!.sdp };
}
async function again(p: RTCPeerConnection) {
  if (pc !== p || !active.value) return;
  const offer = await makeOffer().catch((e) => console.warn("offer", e));
  if (offer && active.value) void write(active.value.call.id, { offer });
}
async function answer(o: Step) {
  n = o.n;
  try {
    const p = await connect();
    if (!p) return;
    await p.setRemoteDescription({ type: "offer", sdp: o.sdp });
    await p.setLocalDescription(await p.createAnswer());
    await gathered(p);
    if (pc === p && active.value) void write(active.value.call.id, { state: "on", answer: { n: o.n, k: key, sdp: p.localDescription!.sdp } });
  } catch (e) { console.warn("answer", e); }
}

/** Relay logins from our server, valid a day. Without them calls still work where the two networks can reach each other. */
let servers: Promise<RTCIceServer[]> | undefined, until = 0;
const STUN: RTCIceServer = { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] };
function ice(): Promise<RTCIceServer[]> {
  if (emulator) return Promise.resolve([]);
  if (servers && Date.now() < until) return servers;
  until = Date.now() + 12 * 3600_000;
  const ask = (async () => {
    const { getFunctions, httpsCallable } = await import("firebase/functions");
    return (await httpsCallable<void, { iceServers: RTCIceServer[] }>(getFunctions(app), "callServers")()).data.iceServers;
  })();
  const late = new Promise<never>((_, no) => setTimeout(() => no(new Error("too slow")), 8000));
  return (servers = Promise.race([ask, late]).then((l) => [STUN, ...l]).catch((e) => { console.warn("relay", e); until = 0; return [STUN]; }));
}

// ---------- Buttons ----------
export function setMic(on: boolean) { active.value?.local?.getAudioTracks().forEach((t) => { t.enabled = on; }); patch({ mic: on }); }
export const setWhere = (where: Where) => patch({ where });
export function setCam(on: boolean) { active.value?.local?.getVideoTracks().forEach((t) => { t.enabled = on; }); patch({ cam: on }); }
export const setBig = (big: boolean) => patch({ big });
export async function flip() {
  const a = active.value, old = a?.local?.getVideoTracks()[0];
  if (!a?.local || !old) return;
  const get = (front: boolean) => navigator.mediaDevices.getUserMedia({ video: { facingMode: front ? "user" : "environment", width: { ideal: 1280 }, height: { ideal: 720 } } });
  old.stop(); // phones open one camera at a time
  let front = !a.front;
  const s = await get(front).catch(() => { front = a.front; return get(front); }).catch(() => undefined), t = s?.getVideoTracks()[0];
  if (!t) return say("Couldn't switch the camera");
  if (active.value?.call.id !== a.call.id) return t.stop();
  t.enabled = active.value.cam;
  for (const x of pc?.getSenders() ?? []) if (x.track?.kind === "video") void x.replaceTrack(t);
  patch({ local: new MediaStream([...a.local.getAudioTracks(), t]), front });
}

// ---------- Siren ----------
/** Sounds on one person's phone for 10 seconds, or until they stop it. It travels like a call: nothing more to listen to. */
export const siren = new Store<Call | undefined>(undefined);
const SIREN = 10_000, done = new Set<string>(), sent = new Map<string, Member>();
export async function sendSiren(group: string, to: Member) {
  if (!navigator.onLine) return say("You're offline");
  if ([...sent.values()].some((m) => m.id === to.id)) return say(`The siren for ${to.name} is still on its way`);
  const id = doc(collection(fs, "calls")).id;
  sent.set(id, to);
  try {
    await setDoc(callRef(id), { from: uid(), to: to.id, name: me.value!.name, toName: to.name, group, video: false, siren: true, state: "ringing", open: [uid(), to.id], ts: serverTimestamp() });
    if (sent.has(id)) say(`Siren sent to ${to.name}`);
    setTimeout(() => { if (sent.delete(id)) { void write(id, { state: "ended", open: [] }); say(`${to.name}'s phone didn't sound the siren. They get a notification`); } }, RING);
  } catch (e) { sent.delete(id); console.warn("siren", e); say("Couldn't send the siren"); }
}
let howl: AudioContext | undefined, howling = 0;
function sirens() {
  for (const [id, to] of sent) if (calls.some((c) => c.id === id && c.state === "on")) { sent.delete(id); say(`The siren is sounding on ${to.name}'s phone`); }
  const now = siren.value;
  if (now) { if (!calls.some((c) => c.id === now.id)) stopSiren(false); return; } // stopped on another device of mine
  const c = calls.find((x) => x.siren && x.to === uid() && !done.has(x.id) && Date.now() - x.ts < 2 * RING);
  if (!c) return;
  done.add(c.id);
  // In the Android app the phone's alarm sounds it, unless a notification already did.
  if (native && !native.siren(c.id, `${c.name} is sounding the siren for you · ${groupOf(c.group)?.name}`)) return;
  quiet(c.id); busy.add("siren");
  siren.set(c);
  if (c.state === "ringing") void write(c.id, { state: "on" });
  howling = window.setTimeout(() => stopSiren(), SIREN);
  if (native) return;
  const session = (navigator as { audioSession?: { type: string } }).audioSession;
  if (session && !active.value) session.type = "playback"; // iPhones: also with the silent switch on
  const a = (howl = new AudioContext()), tone = a.createOscillator(), wave = a.createOscillator(), depth = a.createGain(), loud = a.createGain();
  tone.type = "square"; tone.frequency.value = 950; wave.frequency.value = 0.8; depth.gain.value = 400; loud.gain.value = 0.6;
  wave.connect(depth).connect(tone.frequency); tone.connect(loud).connect(a.destination);
  tone.start(); wave.start();
  void a.resume().catch(() => {}); // a browser that wants a touch first: see the screen in CallView
  navigator.vibrate?.(Array(20).fill([400, 100]).flat());
}
/** A touch anywhere lets a browser that kept quiet play it. */
export const wakeSiren = () => void howl?.resume().catch(() => {});
export function stopSiren(tell = true) {
  const c = siren.value;
  if (!c) return;
  clearTimeout(howling);
  native?.stopSiren(c.id);
  void howl?.close().catch(() => {}); howl = undefined;
  navigator.vibrate?.(0);
  const session = (navigator as { audioSession?: { type: string } }).audioSession;
  if (session?.type === "playback") session.type = "auto";
  busy.delete("siren");
  siren.set(undefined);
  if (tell) void write(c.id, { state: "ended", open: [] });
}

if (native) (window as { onNativeSirenEnd?: (id: string) => void }).onNativeSirenEnd = (id) => { if (siren.value?.id === id) stopSiren(); };

// ---------- Sound and screen ----------
let audio: AudioContext | undefined, tune = 0;
/** "ring" for a call coming in, "wait" while the other phone rings, nothing for silence. Browsers may keep the first one silent. */
function sound(kind?: "ring" | "wait") {
  clearInterval(tune); tune = 0;
  navigator.vibrate?.(0);
  if (!kind) { void audio?.close().catch(() => {}); audio = undefined; return; }
  audio ??= new AudioContext();
  const play = () => {
    void audio?.resume().catch(() => {});
    if (kind === "ring" && native && document.hidden) return; // the notification rings
    if (kind === "ring") navigator.vibrate?.([500, 250, 500]);
    if (!audio || audio.state !== "running") return;
    const beep = (hz: number, at: number, long: number, loud: number) => {
      const o = audio!.createOscillator(), g = audio!.createGain(), t = audio!.currentTime + at;
      o.frequency.value = hz; o.connect(g).connect(audio!.destination);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(loud, t + 0.03); g.gain.setValueAtTime(loud, t + long - 0.05); g.gain.linearRampToValueAtTime(0, t + long);
      o.start(t); o.stop(t + long);
    };
    if (kind === "wait") beep(425, 0, 1, 0.08); else [659, 784, 988, 784, 659, 784, 988].forEach((hz, i) => beep(hz, i * 0.2, 0.19, 0.3));
  };
  play();
  setTimeout(() => { if (tune) play(); }, 300);
  tune = window.setInterval(play, kind === "ring" ? 2500 : 4000);
}
async function awake() { if (active.value && !document.hidden) lock = await navigator.wakeLock?.request("screen").catch(() => undefined); }
document.addEventListener("visibilitychange", () => void awake());
