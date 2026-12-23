import { useEffect, useState, type ReactNode } from "react";
import { mdiAlarmLight, mdiAccountGroup, mdiArrowLeft, mdiDelete, mdiLogout, mdiPencil, mdiStar } from "@mdi/js";
import { collection, getDoc, getDocs, onSnapshot, query, serverTimestamp, updateDoc, where } from "firebase/firestore";
import { kvGet, kvPut } from "./db";
import { emulator, fs, memberRef, uid, usageRef } from "./firebase";
import { loadStars, onChange, starred } from "./messageStore";
import { badName, createGroup, deleteGroup, groupList, groupOf, renameGroup, setGroupPicture } from "./groups";
import { KEEP_DAYS, preview, STORAGE_FREE, STORAGE_MAX, toMember, type Member, type Message } from "./model";
import { back, go, openChat } from "./nav";
import { onlyPicture, pictures, setMyPicture } from "./pictures";
import { mayFillScreen, native } from "./native";
import { pushAnswered, pushOn, pushProblem, startPush, stopPush } from "./push";
import { me, mine, mute, signOut, unsent } from "./session";
import { say, useStore } from "./store";
import { applyTheme, theme, THEMES } from "./theme";
import { listTime } from "./time";
import { Avatar, Dialog, GroupAvatar, Icon, IconButton, PictureButton, Spinner } from "./ui";

const Page = ({ title, children, className = "list" }: { title: string; children: ReactNode; className?: string }) => (
  <section className={"pane " + className}><header className="bar page"><IconButton icon={mdiArrowLeft} label="Back" onClick={back} /><h1>{title}</h1></header><div className="scroll">{children}</div></section>
);
const Switch = ({ label, note, on, set, disabled }: { label: string; note?: string; on: boolean; set: (v: boolean) => void; disabled?: boolean }) => (
  <label className="setting"><span><b>{label}</b>{note && <small>{note}</small>}</span><input type="checkbox" role="switch" checked={on} disabled={disabled} onChange={(e) => set(e.target.checked)} /></label>
);

interface Usage { bytes: number }
/** Read once per start: following it would cost a read per person for every photo sent. */
let usage: Promise<Usage | undefined> | undefined;
function useUsage() {
  const [u, set] = useState<Usage>();
  useEffect(() => {
    usage = getDoc(usageRef).then((s) => s.data() as Usage | undefined).catch(() => { usage = undefined; return undefined; });
    let on = true;
    void usage.then((x) => { if (on) set(x); });
    return () => { on = false; };
  }, []);
  return u;
}

export function Settings() {
  const m = useStore(me)!, t = useStore(theme), used = useUsage(), fills = useStore(mayFillScreen);
  const [name, setName] = useState(m.name), [push, setPush] = useState(pushOn()), [wait, setWait] = useState(false), [ask, setAsk] = useState<"plain" | "unsent">();
  const problem = pushProblem();
  const save = () => {
    const n = name.trim();
    if (!n) return setName(m.name);
    if (n !== m.name) updateDoc(memberRef(m.id), { name: n }).then(() => say("Name saved"), () => say("Couldn't save the name"));
  };
  const toggle = async (on: boolean) => {
    setWait(true);
    try { if (on) await startPush(); else { pushAnswered(); await stopPush(); } } catch (e) { console.warn(e); say(on ? "Notifications couldn't be turned on" : "Couldn't turn them off"); }
    setPush(pushOn()); setWait(false);
  };
  const gb = (used?.bytes ?? 0) / 1e9;
  return (
    <Page title="Settings">
      <div className="info-top"><PictureButton has={!!onlyPicture(useStore(pictures)[m.id])} save={setMyPicture} label="Change my picture"><Avatar name={m.name} size={96} id={m.id} /></PictureButton></div>
      <div className="pad edit"><small>Your name</small><input aria-label="Your name" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} /></div>
      {m.role === "admin" && <><h2>Family</h2><button className="row slim" onClick={() => go({ name: "members" })}><Icon path={mdiAccountGroup} /><b>Members</b></button></>}
      <h2>Notifications</h2>
      <Switch label="New messages" note={problem} on={push && !problem} disabled={wait || !!problem} set={(v) => void toggle(v)} />
      {!fills && <button className="row slim" onClick={() => native?.askFillScreen()}><Icon path={mdiAlarmLight} /><b>Let the siren and calls open on the locked screen</b></button>}
      <h2>Appearance</h2>
      <div className="chips">{THEMES.map((x) => <button key={x} className={t === x ? "on" : ""} aria-pressed={t === x} onClick={() => applyTheme(x)}>{{ dark: "Dark", light: "Light", system: "Same as device" }[x]}</button>)}</div>
      <h2>Shared storage</h2>
      <div className="pad">
        <span>{used ? `${gb < 0.1 ? (gb * 1000).toFixed(0) + " MB" : gb.toFixed(1) + " GB"} of ${STORAGE_FREE / 1e9} GB used by everyone` : "…"}</span>
        <div className="meter"><i className={gb > STORAGE_MAX / 1e9 ? "high" : ""} style={{ width: `${Math.min(100, (gb / (STORAGE_FREE / 1e9)) * 100)}%` }} /></div>
        <small>Messages and files are removed from the server after {KEEP_DAYS} days. If storage nears the free limit, the oldest files go earlier, starred ones last.</small>
      </div>
      <h2>Account</h2>
      <button className="row slim danger" onClick={() => void unsent().then((u) => setAsk(u ? "unsent" : "plain"))}><Icon path={mdiLogout} /><b>Sign out</b></button>
      {emulator && <p className="note">Test version on this computer</p>}
      {ask && <Dialog title="Sign out?" onClose={() => setAsk(undefined)} actions={[{ label: "Sign out", danger: true, onClick: () => void signOut() }]}>
        <p>{ask === "unsent" ? "Some messages or files haven't been sent yet and will be lost. " : ""}Messages saved on this device are removed. Anything older than {KEEP_DAYS} days can't be loaded again.</p>
      </Dialog>}
    </Page>
  );
}

export function Starred() {
  const [list, setList] = useState<Message[]>();
  const m = useStore(me)!;
  useEffect(() => {
    const show = () => void starred(uid()).then(setList);
    show();
    void (async () => {
      const done = (await kvGet<string[]>("stars")) ?? [], missing = m.groups.filter((g) => !done.includes(g));
      if (!missing.length) return;
      await loadStars(missing, uid());
      await kvPut("stars", [...done, ...missing]);
      show();
    })().catch((e) => console.warn("stars", e));
    return onChange(show);
  }, []);
  return (
    <Page title="Starred messages">
      <p className="note">Starred messages stay for everyone; the rest are removed after {KEEP_DAYS} days. Starred files are removed only if the shared storage is full, oldest first.</p>
      {!list ? <div className="center"><Spinner /></div> : !list.length && <p className="empty">Nothing starred yet. Hold a message (or right-click it) and choose Star.</p>}
      {list?.map((x) => (
        <button key={x.id} className="row" onClick={() => openChat(x.group, { id: x.id, ts: x.ts })}>
          <GroupAvatar id={x.group} size={42} />
          <span className="row-text"><span className="line"><b>{x.from === m.id ? "You" : x.name} · {groupOf(x.group)?.name}</b><small>{listTime(x.ts)}</small></span><span className="line"><Icon path={mdiStar} size={14} color="#eab308" /><span className="preview">{preview(x)}</span></span></span>
        </button>
      ))}
    </Page>
  );
}

/** Admin: who may come in, and to which groups. */
export function Members() {
  const [list, setList] = useState<Member[]>(), [mails, setMails] = useState<Record<string, string>>({}), [ask, setAsk] = useState<Member>(), all = useStore(groupList);
  useEffect(() => onSnapshot(collection(fs, "members"), (s) => setList(s.docs.map(toMember)), () => say("Couldn't load the members")), []);
  useEffect(() => { void getDocs(collection(fs, "private")).then((s) => setMails(Object.fromEntries(s.docs.map((d) => [d.id, d.get("email")])))).catch(() => {}); }, [list?.length]);
  const change = (m: Member, data: object) => updateDoc(memberRef(m.id), data).catch(() => say("Couldn't save"));
  const person = (m: Member) => (
    <div key={m.id} className="person">
      <div className="row"><Avatar name={m.name} size={42} id={m.id} /><span className="row-text"><b>{m.name}{m.id === uid() ? " (you)" : ""}{m.role === "admin" ? " · Admin" : ""}</b><small>{mails[m.id]}</small></span></div>
      {m.status !== "approved" ? (
        <div className="chips"><button className="on" onClick={() => change(m, { status: "approved", groups: all.map((g) => g.id), approvedAt: serverTimestamp() })}>Approve</button>{m.status === "waiting" && <button onClick={() => change(m, { status: "blocked" })}>Decline</button>}</div>
      ) : (
        <>
          <small>Groups</small>
          <div className="chips">{all.map((g) => { const on = m.groups.includes(g.id); return <button key={g.id} className={on ? "on" : ""} aria-pressed={on} onClick={() => change(m, { groups: on ? m.groups.filter((x) => x !== g.id) : [...m.groups, g.id] })}>{g.name}</button>; })}</div>
          {m.id !== uid() && <div className="chips"><button onClick={() => change(m, { role: m.role === "admin" ? "member" : "admin" })}>{m.role === "admin" ? "Remove as admin" : "Make admin"}</button><button className="danger" onClick={() => setAsk(m)}>Remove</button></div>}
        </>
      )}
    </div>
  );
  const part = (title: string, status: Member["status"], note?: string) => {
    const l = list?.filter((m) => m.status === status).sort((a, b) => a.name.localeCompare(b.name));
    return !!l?.length && <><h2>{title}</h2>{note && <p className="note">{note}</p>}{l.map(person)}</>;
  };
  return (
    <Page title="Members">
      {!list && <div className="center"><Spinner /></div>}
      {part("Waiting for you", "waiting", "Anyone with the link can ask. Check with the person before you approve.")}
      {part("In the family", "approved")}
      {part("No access", "blocked")}
      {ask && <Dialog title={`Remove ${ask.name}?`} onClose={() => setAsk(undefined)} actions={[{ label: "Remove", danger: true, onClick: () => void change(ask, { status: "blocked", groups: [], role: "member" }) }]}><p>They can no longer read or write, and the messages on their devices are removed. Their own messages stay.</p></Dialog>}
    </Page>
  );
}

const NameField = ({ value, set, problem }: { value: string; set: (v: string) => void; problem?: string }) => (
  <div className="edit"><small>Group name</small><input aria-label="Group name" maxLength={40} value={value} onChange={(e) => set(e.target.value)} />{problem && <small className="problem" role="alert">{problem}</small>}</div>
);

/** Admin: a name, and who is in it. */
export function NewGroup() {
  const [name, setName] = useState(""), [list, setList] = useState<Member[]>(), [people, setPeople] = useState<string[]>([]), [wait, setWait] = useState(false), problem = badName(name);
  useEffect(() => { void getDocs(query(collection(fs, "members"), where("status", "==", "approved"))).then((s) => setList(s.docs.map(toMember).filter((m) => m.id !== uid()).sort((a, b) => a.name.localeCompare(b.name)))).catch(() => { setList([]); say("Couldn't load the members"); }); }, []);
  const create = async () => {
    setWait(true);
    const id = await createGroup(name, people);
    setWait(false);
    if (id) { say("Group created"); go({ name: "chat", id }, true); }
  };
  return (
    <Page title="New group">
      <div className="pad"><NameField value={name} set={setName} problem={problem} /></div>
      <h2>Who is in it, besides you</h2>
      {!list ? <div className="center"><Spinner /></div> : !list.length && <p className="note">Nobody else is in the family yet. You can add people later in Settings, under Members.</p>}
      {list?.map((m) => <label key={m.id} className="row"><Avatar name={m.name} size={42} id={m.id} /><span className="row-text"><b>{m.name}</b></span><input type="checkbox" aria-label={m.name} checked={people.includes(m.id)} onChange={(e) => setPeople(e.target.checked ? [...people, m.id] : people.filter((x) => x !== m.id))} /></label>)}
      <div className="pad"><button className="primary" disabled={!name.trim() || !!problem || wait} onClick={() => void create()}>{wait ? "Creating…" : "Create group"}</button></div>
    </Page>
  );
}

export function Info({ id }: { id: string }) {
  const g = groupOf(id)!, muted = useStore(mine).muted.includes(id), admin = useStore(me)?.role === "admin", old = useStore(pictures);
  const [list, setList] = useState<Member[]>(), [ask, setAsk] = useState<"rename" | "delete">(), [text, setText] = useState("");
  useEffect(() => { void getDocs(query(collection(fs, "members"), where("status", "==", "approved"))).then((s) => setList(s.docs.map(toMember).filter((m) => m.groups.includes(id)))).catch(() => setList([])); }, [id]);
  const start = (what: typeof ask) => { setText(what === "rename" ? g.name : ""); setAsk(what); }, problem = ask === "rename" ? badName(text, id) : undefined;
  const remove = async () => { if (await deleteGroup(id)) { say("Group deleted"); go({ name: "list" }, true); } };
  return (
    <Page title="Group info" className="info">
      <div className="info-top">{admin ? <PictureButton has={!!(g.stored ? g.photo : onlyPicture(old[id]))} save={(url) => setGroupPicture(id, url)} label="Change the group's picture"><GroupAvatar id={id} size={96} /></PictureButton> : <GroupAvatar id={id} size={96} />}<h1>{g.name}</h1></div>
      {admin && <button className="row slim" onClick={() => start("rename")}><Icon path={mdiPencil} /><b>Rename group</b></button>}
      <Switch label="Mute notifications" on={muted} set={(v) => mute(id, v)} />
      <h2>{list ? `${list.length} member${list.length === 1 ? "" : "s"}` : "Members"}</h2>
      {list?.sort((a, b) => a.name.localeCompare(b.name)).map((m) => <div key={m.id} className="row"><Avatar name={m.name} size={42} id={m.id} /><span className="row-text"><b>{m.name}{m.id === uid() ? " (you)" : ""}</b></span>{m.role === "admin" && <small>Admin</small>}</div>)}
      {admin && <button className="row slim danger" onClick={() => start("delete")}><Icon path={mdiDelete} /><b>Delete group</b></button>}
      {ask === "rename" && <Dialog title="Rename group" onClose={() => setAsk(undefined)} actions={[{ label: "Save", disabled: !text.trim() || !!problem || text.trim() === g.name, onClick: () => void renameGroup(id, text).then((ok) => ok && say("Name saved")) }]}><NameField value={text} set={setText} problem={problem} /></Dialog>}
      {ask === "delete" && <Dialog title={`Delete ${g.name}?`} onClose={() => setAsk(undefined)} actions={[{ label: "Delete for everyone", danger: true, disabled: text.trim().toLowerCase() !== g.name.toLowerCase(), onClick: () => void remove() }]}>
        <p>All its messages, photos and files are deleted for everyone, starred ones too. This can't be undone.</p><p>To go ahead, type <b>{g.name}</b>:</p><NameField value={text} set={setText} />
      </Dialog>}
    </Page>
  );
}
