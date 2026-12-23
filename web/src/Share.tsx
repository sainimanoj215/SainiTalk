import { useEffect, useMemo, useState } from "react";
import { mdiClose, mdiFileDocument, mdiSend } from "@mdi/js";
import { groupList } from "./groups";
import { native } from "./native";
import { openChat } from "./nav";
import { sendFile, sendText, typeOf } from "./outbox";
import { me } from "./session";
import { say, Store, useStore } from "./store";
import { GroupAvatar, Icon, IconButton } from "./ui";
import { busy } from "./update";

/** Text and files shared from another app (Android's Share menu). public/sw.js puts them in the cache "shared". */
export interface Shared { text: string; files: File[] }
export const shared = new Store<Shared | undefined>(undefined);

/** Called at every start, so nothing is lost by signing in or reloading first. After an hour it is no longer expected. */
export async function loadShared() {
  if (native) await fromAndroid();
  if (!(await caches.has("shared"))) return;
  const c = await caches.open("shared"), info = await c.match("/shared/info").then((r) => r?.json()).catch(() => undefined);
  if (!info || Date.now() - info.at > 3600e3) return void caches.delete("shared");
  const files: File[] = [];
  for (const [i, name] of (info.names as string[]).entries()) {
    const b = await (await c.match("/shared/" + i))?.blob();
    if (b) files.push(new File([b], name, { type: b.type }));
  }
  if (!info.text && !files.length) return void caches.delete("shared");
  busy.add("shared"); // no reload for an update meanwhile
  shared.set({ text: info.text, files });
}
/** The Android app hands over what was shared the same way as the service worker does. */
async function fromAndroid() {
  const what = native!.takeShared();
  if (!what) return;
  const { text, files } = JSON.parse(what) as { text: string; files: { name: string; type: string }[] }, names: string[] = [];
  await caches.delete("shared");
  const c = await caches.open("shared");
  for (const [i, f] of files.entries()) {
    const r = await fetch("/native-share/" + i);
    if (r.ok) { await c.put("/shared/" + names.length, new Response(await r.blob(), { headers: { "Content-Type": f.type } })); names.push(f.name); }
  }
  if (names.length < files.length) say("Some files couldn't be opened");
  await c.put("/shared/info", new Response(JSON.stringify({ at: Date.now(), text, names })));
}
function finish() {
  void caches.delete("shared");
  busy.delete("shared");
  shared.set(undefined);
}

/** Asks for the group first: nothing is sent by one wrong tap. */
export function ShareTo({ what }: { what: Shared }) {
  const member = useStore(me)!, list = useStore(groupList).filter((g) => member.groups.includes(g.id));
  const [group, setGroup] = useState<string>(), [wait, setWait] = useState(false);
  const pictures = useMemo(() => what.files.map((f) => (typeOf(f) === "image" ? URL.createObjectURL(f) : "")), [what]);
  useEffect(() => () => pictures.forEach((u) => u && URL.revokeObjectURL(u)), [pictures]);
  const send = async () => {
    if (!group) return;
    setWait(true);
    // Files first wait in the local database, so they are safe from here on. Too large ones say so themselves.
    for (const f of what.files) await sendFile(group, typeOf(f), f, f.name);
    for (let i = 0; i < what.text.length; i += 4000) sendText(group, what.text.slice(i, i + 4000));
    finish();
    openChat(group);
  };
  return (
    <section className="pane list share">
      <header className="bar"><IconButton icon={mdiClose} label="Cancel sharing" onClick={finish} disabled={wait} /><h1>Send to…</h1></header>
      <div className="shared">
        {what.files.map((f, i) => (pictures[i] ? <img key={i} src={pictures[i]} alt={f.name} /> : <span key={i} className="shared-file"><Icon path={mdiFileDocument} /><small>{f.name}</small></span>))}
        {what.text && <p>{what.text}</p>}
      </div>
      <div className="scroll" role="radiogroup" aria-label="Group">
        {!list.length && <p className="empty">You aren't in any group yet.</p>}
        {list.map((g) => (
          <button key={g.id} role="radio" aria-checked={group === g.id} className={"row" + (group === g.id ? " active" : "")} disabled={wait} onClick={() => setGroup(g.id)}>
            <GroupAvatar id={g.id} size={50} /><span className="row-text"><b>{g.name}</b></span><i className="dot" />
          </button>
        ))}
      </div>
      <div className="share-send"><button className="primary" disabled={!group || wait} onClick={() => void send()}><span><Icon path={mdiSend} size={18} /> {wait ? "Preparing…" : group ? `Send to ${list.find((g) => g.id === group)?.name}` : "Choose a group"}</span></button></div>
    </section>
  );
}
