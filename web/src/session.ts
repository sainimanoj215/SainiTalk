import { createUserWithEmailAndPassword, onAuthStateChanged, signInWithEmailAndPassword, signOut as out } from "firebase/auth";
import { clearIndexedDbPersistence, getDoc, onSnapshot, serverTimestamp, setDoc, terminate, updateDoc, waitForPendingWrites } from "firebase/firestore";
import { db, kvGet, kvPut, wipe } from "./db";
import { auth, fs, memberRef, privateRef, uid } from "./firebase";
import { followGroups, groupList, knownGroups } from "./groups";
import { toMember, type Member, type Message } from "./model";
import * as saved from "./messageStore";
import { discard, outgoing, startOutbox } from "./outbox";
import { refreshPush, stopPush } from "./push";
import { Store } from "./store";

/** undefined: not known yet; null: signed out. */
export const account = new Store<string | null | undefined>(undefined);
/** My own entry in the member list: whether I'm approved, and my groups. */
export const me = new Store<Member | undefined>(undefined);
interface Private { tokens: string[]; muted: string[]; reads: Record<string, number> }
export const mine = new Store<Private>({ tokens: [], muted: [], reads: {} });
export interface GroupState { last?: Message; unread: number; ready: boolean }
export const groups = new Store<Record<string, GroupState>>({});

let stops: (() => void)[] = [];
/** Documents of mine this device has read. Changing one before that makes Firestore report it as missing for good. */
let privateRead = false;

onAuthStateChanged(auth, (u) => {
  stop();
  account.set(u ? u.uid : null);
  if (u) void begin(u.uid, u.email ?? "");
});
function stop() { stops.forEach((f) => f()); stops = []; }

async function begin(id: string, email: string) {
  // Known from last time: open at once, also offline.
  await knownGroups();
  const known = await kvGet<Member>("member");
  if (known?.id === id && !me.value) me.set(known);
  mine.set({ tokens: [], muted: [], reads: (await kvGet<Private["reads"]>("reads")) ?? {} });
  if (uid() !== id) return;

  const syncing = new Map<string, () => void>();
  let named: (() => void) | undefined;
  const follow = (m: Member) => {
    if (m.status === "approved") named ??= followGroups(() => me.value?.role === "admin");
    const now = m.status === "approved" ? groupList.value.map((g) => g.id).filter((g) => m.groups.includes(g)) : [];
    for (const [g, end] of syncing) if (!now.includes(g)) { end(); syncing.delete(g); }
    for (const g of now) if (!syncing.has(g)) syncing.set(g, followGroup(g, m));
  };
  stops.push(() => { syncing.forEach((f) => f()); named?.(); }, groupList.subscribe(() => { if (me.value) follow(me.value); }), saved.onChange((g) => void refresh(g)));
  if (me.value) follow(me.value);

  stops.push(onSnapshot(memberRef(id), (s) => {
    if (!s.exists()) { if (!s.metadata.fromCache && !joining) me.set(undefined), noMember.set(true); return; }
    const m = toMember(s);
    noMember.set(false);
    me.set(m);
    void kvPut("member", m);
    follow(m);
    // Only the server's word removes anything from this device.
    if (!s.metadata.fromCache) void leave(m.status === "approved" ? m.groups : []);
    if (m.status === "approved") startOutbox();
  }, (e) => console.warn("member", e)));

  stops.push(onSnapshot(privateRef(id), (s) => {
    if (!s.exists()) {
      if (!s.metadata.fromCache && !joining) void setDoc(privateRef(id), { email, tokens: [], muted: [], reads: {} }).catch((e) => console.warn("private", e));
      return;
    }
    privateRead = true;
    const d = s.data() as Private;
    const reads = { ...d.reads };
    // Whichever is further: this device may have read more while offline.
    for (const [g, t] of Object.entries(mine.value.reads)) reads[g] = Math.max(reads[g] ?? 0, t);
    mine.set({ tokens: d.tokens, muted: d.muted, reads });
    for (const g of groupList.value) void refresh(g.id);
    void refreshPush().catch((e) => console.warn("push", e));
  }, (e) => console.warn("private", e)));
}
export const noMember = new Store(false);
/** Nothing stays here of groups I'm no longer in, or that were deleted. */
async function leave(mine: string[]) {
  for (const g of await saved.startedGroups()) if (!mine.includes(g)) await saved.dropGroup(g);
  for (const m of outgoing.value) if (!mine.includes(m.group)) await discard(m.id);
}

function followGroup(g: string, m: Member): () => void {
  let ended = false, end: (() => void) | undefined;
  void refresh(g);
  const run = () => saved.retrying(async () => {
    await saved.start(g);
    if (ended) return;
    await refresh(g);
    const e = await saved.live(g, (err) => { console.warn("listening stopped", g, err); if (!ended) setTimeout(() => { if (!ended) void run(); }, 30_000); });
    if (ended) e(); else end = e;
  }, () => ended);
  void run();
  void m;
  return () => { ended = true; end?.(); };
}

/** The group's line in the list: newest message and unread count, from the local database (no downloads). */
const refreshing = new Map<string, boolean>();
export async function refresh(g: string) {
  if (refreshing.has(g)) { refreshing.set(g, true); return; }
  refreshing.set(g, false);
  try {
    const [last] = await saved.read(g, 1), ready = await saved.isStarted(g);
    // New here: messages from before I was let in don't count as unread.
    const from = mine.value.reads[g] ?? me.value?.approvedAt ?? 0;
    const unread = await saved.countUnread(g, from, uid());
    groups.set({ ...groups.value, [g]: { last, unread, ready } });
  } catch (e) { console.warn("list", e); }
  const again = refreshing.get(g);
  refreshing.delete(g);
  if (again) void refresh(g);
}
// The number on the app's icon.
groups.subscribe(() => {
  const n = Object.values(groups.value).reduce((a, x) => a + x.unread, 0);
  try { void (n ? navigator.setAppBadge?.(n) : navigator.clearAppBadge?.())?.catch(() => {}); } catch { /* not supported */ }
});

// ---------- Read marks ----------
/** At most one write per group in this time, however lively the chat is. */
const READ_EVERY = 15_000;
const timers = new Map<string, number>(), lastWrite = new Map<string, number>();
/** I have seen [g] up to the message at [ts]. A plain number from the message, never a pending server time. */
export function markRead(g: string, ts: number) {
  if ((mine.value.reads[g] ?? 0) >= ts) return;
  mine.set({ ...mine.value, reads: { ...mine.value.reads, [g]: ts } });
  void kvPut("reads", mine.value.reads);
  void refresh(g);
  if (timers.has(g)) return;
  const wait = Math.max(0, (lastWrite.get(g) ?? -READ_EVERY) + READ_EVERY - performance.now());
  timers.set(g, window.setTimeout(() => flushRead(g), wait));
}
export function flushRead(g: string) {
  if (!timers.has(g)) return;
  clearTimeout(timers.get(g)); timers.delete(g);
  lastWrite.set(g, performance.now());
  if (privateRead && uid()) void updateDoc(privateRef(uid()), { [`reads.${g}`]: mine.value.reads[g] }).catch((e) => console.warn("read mark", e));
}
export const mute = (g: string, on: boolean) => {
  if (!privateRead) return;
  const muted = mine.value.muted.filter((x) => x !== g);
  if (on) muted.push(g);
  void updateDoc(privateRef(uid()), { muted }).catch((e) => console.warn("mute", e));
};

// ---------- Joining and leaving ----------
let joining = false;
export async function signUp(name: string, email: string, password: string) {
  joining = true;
  try {
    await createUserWithEmailAndPassword(auth, email, password);
    await askToJoin(name);
  } finally { joining = false; }
}
/** Puts me on the list, waiting for an admin. */
export async function askToJoin(name: string) {
  const u = auth.currentUser!;
  if (!(await getDoc(privateRef(u.uid))).exists()) await setDoc(privateRef(u.uid), { email: u.email, tokens: [], muted: [], reads: {} });
  if (!(await getDoc(memberRef(u.uid))).exists())
    await setDoc(memberRef(u.uid), { name: name.trim(), status: "waiting", role: "member", groups: [], createdAt: serverTimestamp() });
  noMember.set(false);
}
export const signIn = (email: string, password: string) => signInWithEmailAndPassword(auth, email, password);

/** Messages or files that would be lost by signing out now. */
export async function unsent(): Promise<boolean> {
  if (await (await db()).count("outbox")) return true;
  return Promise.race([waitForPendingWrites(fs).then(() => false), new Promise<boolean>((r) => setTimeout(() => r(true), 2500))]);
}
/** Nothing of this account stays on the device. */
export async function signOut() {
  await Promise.race([stopPush().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
  stop();
  await out(auth);
  await terminate(fs).catch(() => {});
  await clearIndexedDbPersistence(fs).catch(() => {});
  await wipe();
  await caches.delete("media-v1").catch(() => {});
  await caches.delete("shared").catch(() => {});
  localStorage.removeItem("emojis");
  localStorage.removeItem("pushAsked");
  history.replaceState(null, "");
  location.replace("/");
}
