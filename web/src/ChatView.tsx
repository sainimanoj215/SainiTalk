import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  mdiArrowLeft, mdiCamera, mdiCancel, mdiChevronDown, mdiClockOutline, mdiClose, mdiContentCopy, mdiDelete, mdiDownload, mdiEmoticonOutline, mdiFileDocument, mdiImageOffOutline,
  mdiKeyboardOutline, mdiMicrophone, mdiPaperclip, mdiPause, mdiPlay, mdiSend, mdiShare, mdiStar, mdiStarOff,
} from "@mdi/js";
import { arrayRemove, arrayUnion, deleteField, doc, serverTimestamp, updateDoc } from "firebase/firestore";
import { active } from "./calls";
import { CallBar, CallButtons } from "./CallView";
import { Camera } from "./Camera";
import { kvGet, kvPut } from "./db";
import { EmojiPanel } from "./Emoji";
import { messagesRef, uid } from "./firebase";
import { clock, Recorder, size } from "./media";
import * as saved from "./messageStore";
import { groupOf } from "./groups";
import { expired, hasFile, preview, safeUrl, type Message, type Reply } from "./model";
import { back, go } from "./nav";
import { native } from "./native";
import { discard, outgoing, retry, sendFile, sendText, typeOf } from "./outbox";
import { flushRead, markRead, me as meStore, mine } from "./session";
import { say, useStore } from "./store";
import { dayHeader, dayKey, time } from "./time";
import { Avatar, colorOf, Dialog, GroupAvatar, Icon, IconButton, Menu, Spinner, useHold } from "./ui";
import { busy } from "./update";

const PAGE = 50;
export function ChatView({ id, at }: { id: string; at?: { id: string; ts: number } }) {
  return <Chat key={id} group={id} at={at} />;
}

/** The newest [count] messages from the local database, older ones downloaded when scrolled to. */
function useMessages(group: string, at?: { ts: number }) {
  const [rows, setRows] = useState<Message[]>(), [count, setCount] = useState(PAGE);
  const state = useRef({ count: PAGE, closed: false });
  const load = async () => {
    const list = await saved.read(group, state.current.count);
    if (!state.current.closed && (list.length || (await saved.isStarted(group)))) setRows(list);
  };
  useEffect(() => {
    state.current.closed = false;
    void load();
    const stop = saved.onChange((g) => { if (g === group) void load(); });
    return () => { state.current.closed = true; stop(); };
  }, [group]);
  useEffect(() => {
    state.current.count = count;
    void load();
    void saved.retrying(async () => { await saved.fill(group, count); }, () => state.current.closed || state.current.count !== count).then(load);
  }, [group, count, rows === undefined]);
  // Opened from the starred list: as far back as that message.
  useEffect(() => {
    if (!at) return;
    void (async () => {
      for (let n = PAGE; ; n += 200) {
        await saved.fill(group, n);
        const need = await saved.countSince(group, at.ts), list = await saved.read(group, n);
        if (list.length < n || list[list.length - 1].ts <= at.ts) return setCount((c) => Math.max(c, need + 10));
      }
    })().catch(() => say("Couldn't load older messages"));
  }, [at?.ts]);
  return { rows, more: !!rows && rows.length >= count, loadMore: () => setCount((c) => c + PAGE) };
}

type Item = { key: string; m: Message; day?: string; first: boolean; unread?: number };

function Chat({ group, at }: { group: string; at?: { id: string; ts: number } }) {
  const g = groupOf(group)!, me = uid(), member = useStore(meStore)!;
  const { rows, more, loadMore } = useMessages(group, at);
  const sending = useStore(outgoing);
  const [actions, setActions] = useState<Message>(), [replyTo, setReplyTo] = useState<Message>(), [ask, setAsk] = useState<{ kind: "delete" | "unstar"; m: Message }>();
  const [viewer, setViewer] = useState<string>(), [flash, setFlash] = useState<string>(), [away, setAway] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const [today, setToday] = useState(() => new Date().toDateString());
  useEffect(() => { const t = setInterval(() => setToday(new Date().toDateString()), 60_000); return () => clearInterval(t); }, []);

  // Where I had read up to when I opened the chat: the "unread" line stays there.
  const [openedAt] = useState(() => mine.value.reads[group] ?? member.approvedAt);
  const messages = useMemo(() => {
    const have = new Set(rows?.map((m) => m.id));
    return rows && [...sending.filter((m) => m.group === group && !have.has(m.id)), ...rows].sort((a, b) => b.ts - a.ts);
  }, [rows, sending]);
  const items = useMemo(() => {
    const list = messages ?? [], out: Item[] = [];
    const fresh = rows?.filter((m) => m.ts > openedAt && m.from !== me && !m.deleted) ?? [], firstNew = fresh[fresh.length - 1]?.id;
    list.forEach((m, i) => {
      const older = list[i + 1], newDay = !older || dayKey(older.ts) !== dayKey(m.ts);
      out.push({ key: m.id, m, day: newDay ? dayHeader(m.ts) : undefined, first: newDay || older.from !== m.from, unread: m.id === firstNew ? fresh.length : undefined });
    });
    return out;
  }, [messages, today]);
  const media = useMemo(() => (messages ?? []).filter((m) => (m.type === "image" || m.type === "video") && hasFile(m) && safeUrl(m.media!.url)).reverse(), [messages]);

  // Read marks: only while the chat is really on screen.
  const newestIn = rows?.find((m) => m.from !== me)?.ts ?? 0;
  useEffect(() => {
    const seen = () => {
      if (document.hidden) return flushRead(group);
      if (newestIn) markRead(group, newestIn);
      native?.chat(group);
      void navigator.serviceWorker?.ready.then((r) => r.getNotifications({ tag: group })).then((l) => l.forEach((n) => n.close())).catch(() => {});
    };
    seen();
    document.addEventListener("visibilitychange", seen);
    return () => document.removeEventListener("visibilitychange", seen);
  }, [newestIn]);
  useEffect(() => () => { flushRead(group); native?.chat(""); }, []);

  // The list starts at the bottom and stays there as messages arrive. If I scrolled up, keep my place.
  const newest = messages?.[0], last = useRef<{ id?: string; height: number }>({ height: 0 }), near = useRef(true);
  useLayoutEffect(() => {
    const el = scroll.current!, grew = el.scrollHeight - last.current.height;
    if (newest && last.current.id !== undefined && newest.id !== last.current.id) {
      if (newest.from === me || near.current) el.scrollTop = 0;
      else if (!CSS.supports("overflow-anchor", "auto")) el.scrollTop -= grew;
    }
    last.current = { id: newest?.id ?? "", height: el.scrollHeight };
  }, [items]);

  // Older messages load when the top comes near.
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!more || !top.current) return;
    const o = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) loadMore(); }, { root: scroll.current, rootMargin: "600px" });
    o.observe(top.current);
    return () => o.disconnect();
  }, [more, items.length]);

  const jump = (id: string) => {
    const el = document.getElementById("m_" + id);
    if (!el) return say("The original message isn't here any more");
    el.scrollIntoView({ block: "center" });
    setFlash(id); setTimeout(() => setFlash(undefined), 1500);
  };
  const wanted = useRef<string>(undefined);
  useEffect(() => { wanted.current = at?.id; }, [at?.id]);
  useEffect(() => { if (wanted.current && items.some((i) => i.key === wanted.current)) { jump(wanted.current); wanted.current = undefined; } }, [items, at?.id]);

  const change = (m: Message, data: object) =>
    void updateDoc(doc(messagesRef(group), m.id), { ...data, updatedAt: serverTimestamp() }).catch((e) => { console.warn("change", e); say(e.code === "not-found" ? "This message is no longer on the server" : "Couldn't change the message"); });
  const star = (m: Message, on: boolean) =>
    change(m, { starredBy: on ? arrayUnion(me) : arrayRemove(me), starred: on || m.starredBy.some((x) => x !== me) });
  const remove = (m: Message) => change(m, { deleted: true, text: "", hasMedia: false, media: deleteField(), mediaGone: deleteField(), reply: deleteField(), starred: false, starredBy: [] });
  const old = (m: Message) => Date.now() - m.ts / 1000 > 30 * 86_400_000;

  return (
    <section className="pane chat" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); [...e.dataTransfer.files].forEach((f) => void sendFile(group, typeOf(f), f, f.name)); }}>
      <header className="bar">
        <IconButton icon={mdiArrowLeft} label="Back" onClick={back} />
        <button className="head" aria-label={`${g.name}, group info`} onClick={() => go({ name: "info", id: group })}><GroupAvatar id={group} size={38} /><h1>{g.name}<small>Group info</small></h1></button>
        <CallButtons group={group} />
      </header>
      <CallBar />
      <div className="messages" ref={scroll} onScroll={(e) => { const y = e.currentTarget.scrollTop; near.current = y > -80; setAway(y < -400); }}>
        {!messages && <div className="center"><Spinner /></div>}
        {messages && !items.length && <p className="chip info">Say hi to everyone in {g.name} 👋</p>}
        {items.map((it) => (
          <Fragment key={it.key}>
            <Bubble m={it.m} me={me} first={it.first} flash={flash === it.key} onOpen={(m) => setViewer(m.id)} onHold={setActions} onJump={jump} />
            {it.unread && <p className="unread-line">{it.unread} unread message{it.unread > 1 ? "s" : ""}</p>}
            {it.day && <p className="chip">{it.day}</p>}
          </Fragment>
        ))}
        {more && <div ref={top} className="center small"><Spinner /></div>}
      </div>
      {away && <button className="jump" aria-label="Scroll to latest" onClick={() => scroll.current!.scrollTo({ top: 0, behavior: "smooth" })}><Icon path={mdiChevronDown} /></button>}
      <Composer group={group} replyTo={replyTo} clear={() => setReplyTo(undefined)} />

      {actions && (
        <div className="overlay dim" onClick={() => setActions(undefined)} onKeyDown={(e) => { if (e.key === "Escape") setActions(undefined); }}>
          <div className="sheet" role="menu" onClick={(e) => { e.stopPropagation(); setActions(undefined); }}>
            {!actions.deleted && <Act focus icon={mdiShare} flip label="Reply" on={() => setReplyTo(actions)} />}
            {!actions.deleted && !expired(actions) && !actions.starredBy.includes(me) && <Act icon={mdiStar} label="Star (keep for everyone)" on={() => star(actions, true)} />}
            {!actions.deleted && actions.starredBy.includes(me) && <Act icon={mdiStarOff} label="Remove star" on={() => old(actions) && actions.starredBy.length === 1 ? setAsk({ kind: "unstar", m: actions }) : star(actions, false)} />}
            {!actions.deleted && member.role === "admin" && actions.starredBy.some((x) => x !== me) && <Act icon={mdiStarOff} label="Remove everyone's star" on={() => change(actions, { starred: false, starredBy: [] })} />}
            {!actions.deleted && actions.text && <Act icon={mdiContentCopy} label="Copy" on={() => navigator.clipboard.writeText(actions.text).then(() => say("Copied"), () => say("Couldn't copy"))} />}
            {hasFile(actions) && safeUrl(actions.media!.url) && <Act icon={mdiDownload} label="Open or save file" on={() => window.open(actions.media!.url, "_blank", "noopener")} />}
            {!actions.deleted && actions.from === me && !expired(actions) && <Act icon={mdiDelete} label="Delete for everyone" on={() => setAsk({ kind: "delete", m: actions })} />}
            {actions.deleted && <p className="note">This message was deleted</p>}
          </div>
        </div>
      )}
      {ask?.kind === "delete" && <Dialog title="Delete for everyone?" onClose={() => setAsk(undefined)} actions={[{ label: "Delete", danger: true, onClick: () => remove(ask.m) }]}>{ask.m.starredBy.some((x) => x !== me) && <p>Someone else has starred this message.</p>}</Dialog>}
      {ask?.kind === "unstar" && <Dialog title="Remove the star?" onClose={() => setAsk(undefined)} actions={[{ label: "Remove star", danger: true, onClick: () => star(ask.m, false) }]}><p>This message is more than 30 days old, so it and its file will be removed from the server.</p></Dialog>}
      {viewer && <Viewer media={media} start={viewer} onClose={() => setViewer(undefined)} />}
    </section>
  );
}

function Act({ icon, label, on, flip, focus }: { icon: string; label: string; on: () => void; flip?: boolean; focus?: boolean }) {
  return <button role="menuitem" className="act" autoFocus={focus} onClick={on}><span className={flip ? "flip" : ""}><Icon path={icon} /></span>{label}</button>;
}

function withLinks(text: string): ReactNode[] {
  return text.split(/(https?:\/\/[^\s]+|www\.[^\s]+)/).map((p, i) => i % 2 === 0 ? p
    : <a key={i} href={p.startsWith("www.") ? "https://" + p : p} target="_blank" rel="noopener noreferrer">{p}</a>);
}
/** One to three emojis and nothing else are shown large. */
const parts = "Segmenter" in Intl ? new Intl.Segmenter() : undefined;
function onlyEmoji(text: string) {
  const l = parts && text.length < 60 ? [...parts.segment(text.replace(/\s/g, ""))].map((s) => s.segment) : [];
  return l.length > 0 && l.length <= 3 && l.every((s) => /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(s));
}

interface BubbleProps { m: Message; me: string; first: boolean; flash: boolean; onOpen: (m: Message) => void; onHold: (m: Message) => void; onJump: (id: string) => void }
const same = (a: BubbleProps, b: BubbleProps) => a.m === b.m && a.first === b.first && a.flash === b.flash;
const Bubble = memo(function Bubble({ m, me, first, flash, onOpen, onHold, onJump }: BubbleProps) {
  const own = m.from === me, sendingFile = m.progress !== undefined || !!m.failed;
  const hold = useHold(() => { if (!sendingFile) onHold(m); });
  return (
    <div id={"m_" + m.id} className={"line-msg" + (own ? " mine" : "") + (flash ? " flash" : "")}>
      {!own && (first ? <Avatar id={m.from} name={m.name} size={30} /> : <i className="no-avatar" />)}
      <div className="bubble" {...hold}>
        {!own && first && <b className="who first" style={{ color: colorOf(m.from) }}>{m.name}</b>}
        {m.deleted ? <span className="gone"><Icon path={mdiCancel} size={16} /> {own ? "You deleted this message" : "This message was deleted"}</span> : (
          <>
            {m.reply && <button className="quote" onClick={() => onJump(m.reply!.id)}><b>{m.reply.from === me ? "You" : m.reply.name}</b><span>{m.reply.text}</span></button>}
            <Content m={m} onOpen={onOpen} />
            {m.text && <span className={!m.reply && onlyEmoji(m.text) ? "text-big" : "text-body"}>{withLinks(m.text)}</span>}
            {m.failed && <span className="failed">{m.failed}.<button onClick={() => void retry(m.id)}>Try again</button><button onClick={() => void discard(m.id)}>Remove</button></span>}
          </>
        )}
        <span className="meta">{m.starredBy.length > 0 && <span className="star" aria-label="Starred"><Icon path={mdiStar} size={13} /></span>}{time(m.ts)}{m.pending && !m.failed && <span aria-label="Sending"><Icon path={mdiClockOutline} size={13} /></span>}</span>
        {!sendingFile && <button className="more" aria-label="Message menu" onClick={() => onHold(m)}><Icon path={mdiChevronDown} size={20} /></button>}
        {m.progress !== undefined && !m.failed && <button className="more" style={{ opacity: 1, display: "block" }} aria-label="Cancel sending" onClick={() => void discard(m.id)}><Icon path={mdiClose} size={20} /></button>}
      </div>
    </div>
  );
}, same);

const Progress = ({ p }: { p: number }) => <span className="progress" role="progressbar" aria-valuenow={Math.round(p * 100)}><i style={{ width: `${Math.max(4, p * 100)}%` }} /></span>;
const KIND = { image: "photo", video: "video", voice: "voice message", file: "file", text: "" };
const Missing = ({ m }: { m: Message }) => (
  <span className="missing"><Icon path={mdiImageOffOutline} size={20} />{!m.mediaGone && !expired(m) ? `Couldn't load this ${KIND[m.type]}` : `This ${KIND[m.type]} is no longer stored`}</span>
);

function Content({ m, onOpen }: { m: Message; onOpen: (m: Message) => void }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [m.media?.url]);
  if (m.type === "text" || !m.media) return null;
  if (m.mediaGone || broken) return <Missing m={m} />;
  const a = m.media, url = safeUrl(a.url);
  if (m.type === "voice") return <Voice m={m} onBroken={() => setBroken(true)} />;
  if (m.type === "file") return (
    <a className="file" href={url || undefined} target="_blank" rel="noopener noreferrer"><Icon path={mdiFileDocument} size={32} /><span><b>{a.name}</b><small>{size(a.size)}</small></span>{m.progress !== undefined && <Progress p={m.progress} />}</a>
  );
  const src = m.localUrl ?? safeUrl(m.type === "image" ? a.url : a.thumb);
  // Known size: the space is reserved, so the chat doesn't jump when the photo arrives.
  const ratio = a.w && a.h ? Math.min(1.8, Math.max(0.75, a.w / a.h)) : 1.33;
  return (
    <button className="thumb" style={{ aspectRatio: ratio }} aria-label={m.type === "video" ? "Play video" : "Open photo"} onClick={() => url && onOpen(m)}>
      {src && <img src={src} alt="" loading="lazy" draggable={false} onError={() => { if (!m.localUrl) setBroken(true); }} />}
      {m.type === "video" && <i className="play"><Icon path={mdiPlay} size={30} /></i>}
      {m.type === "video" && a.ms > 0 && <small>{clock(a.ms)}</small>}
      {m.progress !== undefined && <Progress p={m.progress} />}
    </button>
  );
}

let playing: HTMLAudioElement | undefined;
function Voice({ m, onBroken }: { m: Message; onBroken: () => void }) {
  const audio = useRef<HTMLAudioElement>(null), url = safeUrl(m.media!.url), ms = m.media!.ms;
  const [on, setOn] = useState(false), [at, setAt] = useState(0);
  // Recordings made in a browser may not know their own length: use the one saved with the message.
  const total = ms / 1000 || 1;
  useEffect(() => () => { audio.current?.pause(); }, []);
  const toggle = () => {
    const a = audio.current!;
    if (!a.paused) return a.pause();
    if (playing && playing !== a) playing.pause();
    playing = a;
    a.play().catch((e: Error) => { if (e.name === "AbortError") return; if (expired(m)) onBroken(); else say("Couldn't play this recording"); });
  };
  return (
    <span className="voice">
      <button aria-label={on ? "Pause" : "Play"} disabled={!url} onClick={toggle}><Icon path={on ? mdiPause : mdiPlay} size={30} /></button>
      <input type="range" aria-label="Position" min={0} max={total} step={0.1} value={Math.min(at, total)} onChange={(e) => { if (audio.current) audio.current.currentTime = +e.target.value; setAt(+e.target.value); }} />
      <small>{clock(on || at ? at * 1000 : ms)}</small>
      {url && <audio ref={audio} src={url} preload="none" onPlay={() => setOn(true)} onPause={() => setOn(false)} onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)} onEnded={() => { setOn(false); setAt(0); }} />}
      {m.progress !== undefined && <Progress p={m.progress} />}
    </span>
  );
}

/** Photos and videos of the chat, full screen: swipe or use the arrow keys, double-tap to zoom. */
function Viewer({ media, start, onClose }: { media: Message[]; start: string; onClose: () => void }) {
  const strip = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState<string>();
  useLayoutEffect(() => { strip.current!.scrollLeft = strip.current!.clientWidth * Math.max(0, media.findIndex((m) => m.id === start)); }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (d) strip.current!.scrollBy({ left: d * strip.current!.clientWidth, behavior: "smooth" });
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);
  return (
    <div className="viewer" role="dialog" aria-label="Photos and videos">
      <IconButton icon={mdiClose} label="Close" onClick={onClose} className="viewer-close" />
      <div className={"strip" + (zoom ? " locked" : "")} ref={strip} onScroll={(e) => e.currentTarget.querySelectorAll("video").forEach((v) => { const r = v.getBoundingClientRect(); if (r.right <= 0 || r.left >= innerWidth) v.pause(); })}>
        {media.map((m) => (
          <div key={m.id} className={zoom === m.id ? "zoomed" : ""} onDoubleClick={() => m.type === "image" && setZoom(zoom === m.id ? undefined : m.id)}>
            {m.type === "image" ? <img src={m.media!.url} alt="" loading={m.id === start ? "eager" : "lazy"} draggable={false} /> : <video src={m.media!.url} poster={safeUrl(m.media!.thumb) || undefined} controls playsInline preload="none" />}
          </div>
        ))}
      </div>
    </div>
  );
}

const mouse = matchMedia("(pointer: fine)");
const toReply = (m: Message): Reply => ({ id: m.id, from: m.from, name: m.name, text: preview(m).slice(0, 200) });

function Composer({ group, replyTo, clear }: { group: string; replyTo?: Message; clear: () => void }) {
  const [text, setText] = useState(""), [panel, setPanel] = useState(false), [menu, setMenu] = useState<{ x: number; y: number }>(), [rec, setRec] = useState<{ ms: number }>(), [camera, setCamera] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null), files = useRef<HTMLInputElement>(null), recorder = useRef(new Recorder());
  const reply = replyTo && toReply(replyTo);
  useEffect(() => { if (replyTo) box.current?.focus(); }, [replyTo?.id]);
  useLayoutEffect(() => { const b = box.current; if (b) { b.style.height = "auto"; b.style.height = Math.min(b.scrollHeight, 130) + "px"; } }, [text, rec]);
  useEffect(() => () => { void recorder.current.stop(); }, []);
  // What I was typing is still there when I come back to this group.
  const typed = useRef(false);
  useEffect(() => { void kvGet<string>("draft." + group).then((t) => { if (t && !typed.current) setText(t); }); }, []);
  const type = (t: string) => { typed.current = true; setText(t); void kvPut("draft." + group, t); };
  useEffect(() => { if (text.trim() || rec) busy.add("composer"); else busy.delete("composer"); return () => { busy.delete("composer"); }; }, [!!text.trim(), !!rec]);
  useEffect(() => {
    if (!rec) return;
    const t = setInterval(() => setRec({ ms: recorder.current.ms }), 200);
    return () => clearInterval(t);
  }, [!!rec]);

  const send = () => { if (!text.trim()) return; sendText(group, text, reply); type(""); clear(); };
  const insert = (e: string) => {
    const b = box.current!, from = b.selectionStart, to = b.selectionEnd;
    type(text.slice(0, from) + e + text.slice(to));
    requestAnimationFrame(() => b.setSelectionRange(from + e.length, from + e.length));
  };
  const choose = (accept: string) => { files.current!.accept = accept; files.current!.click(); };
  const sendFiles = (list: FileList | File[] | null | undefined) => {
    if (!list?.length) return;
    const all = [...list];
    // One after another, so they arrive in the order they were chosen.
    void (async () => { for (const [i, f] of all.entries()) await sendFile(group, typeOf(f), f, f.name, i ? {} : { reply }); })();
    clear();
  };
  const record = async () => { try { await recorder.current.start(); setRec({ ms: 0 }); } catch { say("Allow the microphone to send voice messages"); } };
  const finish = async (keep: boolean) => {
    const r = await recorder.current.stop();
    setRec(undefined);
    if (!keep) return;
    if (!r) return say("Voice message too short");
    void sendFile(group, "voice", r.blob, `voice.${r.ext}`, { ms: r.durationMs, reply });
    clear();
  };
  return (
    <footer>
      {reply && <div className="replying"><span><b>{reply.from === uid() ? "You" : reply.name}</b><small>{reply.text}</small></span><IconButton icon={mdiClose} label="Cancel reply" onClick={clear} /></div>}
      {rec ? (
        <div className="composer"><IconButton icon={mdiDelete} label="Discard recording" onClick={() => finish(false)} /><span className="recording"><i />{clock(rec.ms)} <small>Recording…</small></span><button className="send" aria-label="Send voice message" onClick={() => finish(true)}><Icon path={mdiSend} /></button></div>
      ) : (
        <div className="composer">
          <div className="box">
            <IconButton icon={panel ? mdiKeyboardOutline : mdiEmoticonOutline} label={panel ? "Keyboard" : "Emoji"} onClick={() => { setPanel(!panel); if (panel || mouse.matches) box.current?.focus(); else box.current?.blur(); }} />
            <textarea ref={box} rows={1} maxLength={4000} placeholder="Message" aria-label="Message" autoCapitalize="sentences" value={text} onChange={(e) => type(e.target.value)}
              onFocus={() => { if (!mouse.matches) setPanel(false); }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && mouse.matches) { e.preventDefault(); send(); }
                if (e.key === "Escape" && reply) clear();
              }}
              onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); sendFiles(e.clipboardData.files); } }} />
            <IconButton icon={mdiPaperclip} label="Attach" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left - 120, y: r.top - 170 }); }} />
            {!text.trim() && <IconButton icon={mdiCamera} label="Camera" onClick={() => (active.value ? say("You're in a call") : setCamera(true))} />}
          </div>
          {text.trim() ? <button className="send" aria-label="Send" onMouseDown={(e) => e.preventDefault()} onClick={send}><Icon path={mdiSend} /></button>
            : <button className="send" aria-label="Record voice message" onClick={record}><Icon path={mdiMicrophone} /></button>}
        </div>
      )}
      {panel && !rec && <EmojiPanel onPick={insert} />}
      <input ref={files} type="file" multiple hidden onChange={(e) => { sendFiles(e.target.files); e.target.value = ""; }} />
      {camera && <Camera onSend={sendFiles} onClose={() => setCamera(false)} />}
      {menu && <Menu at={menu} onClose={() => setMenu(undefined)} items={[
        { label: "Photos and videos", onClick: () => choose("image/*,video/*") },
        { label: "File", onClick: () => choose("*/*") },
      ]} />}
    </footer>
  );
}
