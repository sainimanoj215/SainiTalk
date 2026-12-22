import { useEffect, useState } from "react";
import { updateDoc } from "firebase/firestore";
import { mdiCog, mdiForum, mdiPlus, mdiStar } from "@mdi/js";
import { Auth, Waiting } from "./Auth";
import { CallBar, Calls } from "./CallView";
import { ChatView } from "./ChatView";
import { memberRef } from "./firebase";
import { groupList, MAX_GROUPS } from "./groups";
import { preview } from "./model";
import { go, openChat, route } from "./nav";
import { followPictures } from "./pictures";
import { pushAnswered, pushOffer, startPush } from "./push";
import { Info, Members, NewGroup, Settings, Starred } from "./Screens";
import { account, groups, me, mine, noMember } from "./session";
import { ShareTo, shared } from "./Share";
import { say, toast, useStore } from "./store";
import { listTime } from "./time";
import { GroupAvatar, Icon, IconButton, Spinner } from "./ui";
import { outgoing } from "./outbox";

export function useOnline() {
  const [on, set] = useState(navigator.onLine);
  useEffect(() => {
    const f = () => set(navigator.onLine);
    addEventListener("online", f); addEventListener("offline", f);
    return () => { removeEventListener("online", f); removeEventListener("offline", f); };
  }, []);
  return on;
}

export function App() {
  const id = useStore(account), member = useStore(me), missing = useStore(noMember), text = useStore(toast);
  return (
    <>
      {id === null ? <Auth /> : member?.status === "approved" ? <><Home /><Calls /></> : member || missing ? <Waiting /> : <div className="auth"><div><Spinner /></div></div>}
      {text && <div className="toast" role="status">{text}</div>}
    </>
  );
}

function Home() {
  const r = useStore(route), member = useStore(me)!, what = useStore(shared), all = useStore(groupList);
  useEffect(() => followPictures(), []);
  if (what) return <div className="home"><ShareTo what={what} /></div>;
  const open = (r.name === "chat" || r.name === "info") && member.groups.includes(r.id) && all.some((g) => g.id === r.id) ? r : undefined;
  return (
    <div className={"home" + (open ? " in-chat" : "")}>
      {r.name === "settings" ? <Settings /> : r.name === "starred" ? <Starred /> : r.name === "members" && member.role === "admin" ? <Members /> : r.name === "new-group" && member.role === "admin" ? <NewGroup /> : <Groups active={open?.id} />}
      {open?.name === "chat" ? <ChatView id={open.id} at={open.at} /> : open ? <Info id={open.id} />
        : <section className="pane chat none"><Icon path={mdiForum} size={64} color="var(--meta)" /><p className="empty">Choose a group to start chatting</p></section>}
    </div>
  );
}

const joinAll = (id: string) => updateDoc(memberRef(id), { groups: groupList.value.map((g) => g.id) }).catch(() => say("Couldn't save"));

function Groups({ active }: { active?: string }) {
  const member = useStore(me)!, state = useStore(groups), muted = useStore(mine).muted, sending = useStore(outgoing), online = useOnline();
  const all = useStore(groupList), list = all.filter((g) => member.groups.includes(g.id));
  return (
    <section className="pane list">
      <header className="bar"><h1>Saini Talk</h1>{member.role === "admin" && all.length < MAX_GROUPS && <IconButton icon={mdiPlus} label="New group" onClick={() => go({ name: "new-group" })} />}<IconButton icon={mdiStar} label="Starred messages" onClick={() => go({ name: "starred" })} /><IconButton icon={mdiCog} label="Settings" onClick={() => go({ name: "settings" })} /></header>
      <CallBar />
      {!online && <p className="offline">Offline. Messages will be sent when you're back online</p>}
      <div className="scroll">
        <PushOffer />
        {!list.length && (member.role === "admin"
          ? <div className="empty"><p>You aren't in any group yet.</p><button className="primary" onClick={() => void joinAll(member.id)}>Join all groups</button><p>You can change this later in Settings, under Members.</p></div>
          : <p className="empty">You aren't in any group yet. Ask the family admin to add you.</p>)}
        {list.map((g) => {
          const s = state[g.id], up = sending.find((m) => m.group === g.id), last = up && (!s?.last || up.ts > s.last.ts) ? up : s?.last;
          return (
            <button key={g.id} className={"row" + (active === g.id ? " active" : "")} onClick={() => openChat(g.id)}>
              <GroupAvatar id={g.id} size={50} />
              <span className="row-text">
                <span className="line"><b>{g.name}</b><small className={s?.unread ? "new" : ""}>{listTime(last?.ts)}</small></span>
                <span className="line">
                  <span className="preview">{last ? <>{last.from === member.id ? "You" : last.name}: {preview(last)}</> : s?.ready ? "No messages yet" : online ? "Loading…" : "Not loaded yet"}</span>
                  {muted.includes(g.id) && <small>Muted</small>}
                  {!!s?.unread && <span className="badge" aria-label={`${s.unread} unread`}>{s.unread > 99 ? "99+" : s.unread}</span>}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

/** Browsers show their own question only after a tap, so ask here first. */
function PushOffer() {
  const [offer, setOffer] = useState(pushOffer), [wait, setWait] = useState(false);
  if (!offer) return null;
  const done = () => { pushAnswered(); setOffer(undefined); };
  const start = async () => {
    setWait(true);
    try { await startPush(); say("Notifications are on"); done(); }
    // Refused: Settings explains it. Anything else, such as no internet: leave the offer.
    catch (e) { console.warn(e); say("Notifications couldn't be turned on"); if (Notification.permission !== "granted") done(); else setWait(false); }
  };
  return (
    <div className="offer" role="region" aria-label="Notifications">
      <b>Know when the family writes</b>
      <p>{offer === "ask" ? "Get a notification for new messages." : "For notifications on iPhone, add this app to the Home Screen: tap Share, then Add to Home Screen, and open it from there."}</p>
      <div>{offer === "ask" ? <><button onClick={done} disabled={wait}>Not now</button><button className="yes" onClick={() => void start()} disabled={wait}>Turn on</button></> : <button onClick={done}>OK</button>}</div>
    </div>
  );
}
