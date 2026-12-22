import {
  getDocsFromServer, limit, onSnapshot, orderBy, query, where,
  type DocumentData, type QueryConstraint, type QueryDocumentSnapshot, type Unsubscribe,
} from "firebase/firestore";
import { db } from "./db";
import { fromMicros, messagesRef, micros } from "./firebase";
import { expired, toMessage, type Message } from "./model";

/**
 * Messages saved on this device (IndexedDB), so each one is downloaded once:
 * - the first time, a group's newest page; older pages only when scrolled to;
 * - then only new and changed messages: every write sets `updatedAt`, and listening resumes at the newest one seen;
 * - only server answers move that mark: Firestore's offline copy may have gaps.
 * The server removes messages after 30 days. Devices keep their copy, so they don't need to be told.
 */
const PAGE = 50;
/** Listening resumes a little before the mark, in case two writes were confirmed out of order. */
const OVERLAP = 5_000_000;
type Doc = QueryDocumentSnapshot<DocumentData>;

const listeners = new Set<(group: string) => void>();
export function onChange(f: (group: string) => void): () => void { listeners.add(f); return () => { listeners.delete(f); }; }
const changed = (group: string) => listeners.forEach((f) => f(group));

// One write after another, so an older copy never replaces a newer one.
let queue: Promise<unknown> = Promise.resolve();
const write = <T>(f: () => Promise<T>): Promise<T> => {
  const p = queue.then(f);
  queue = p.catch((e) => console.warn("saving messages", e));
  return p;
};

const range = (group: string, from: number) => IDBKeyRange.bound([group, from], [group, Infinity]);
const time = (d: Doc) => micros(d.get("ts"));

/** Newest first, only the part saved without gaps. */
export async function read(group: string, count: number): Promise<Message[]> {
  const tx = (await db()).transaction(["messages", "sync"]);
  const from = (await tx.objectStore("sync").get(group))?.from ?? Infinity;
  const out: Message[] = [];
  let c = await tx.objectStore("messages").index("byTime").openCursor(range(group, 0), "prev");
  while (c && out.length < count) {
    if (c.value.ts >= from || c.value.pending) out.push(c.value);
    c = await c.continue();
  }
  return out;
}
export const isStarted = async (group: string) => !!(await (await db()).get("sync", group));
export const startedGroups = async () => (await db()).getAllKeys("sync");
/** How many messages of the gap-free part are at least as new as [ts]. */
export const countSince = async (group: string, ts: number) => (await db()).countFromIndex("messages", "byTime", range(group, ts));
export async function countUnread(group: string, after: number, me: string, max = 100): Promise<number> {
  const tx = (await db()).transaction(["messages", "sync"]);
  const from = (await tx.objectStore("sync").get(group))?.from ?? Infinity;
  let n = 0;
  let c = await tx.objectStore("messages").index("byTime").openCursor(range(group, Math.max(after + 1, from)));
  while (c && n < max) { if (c.value.from !== me && !c.value.deleted) n++; c = await c.continue(); }
  return n;
}
export const starred = async (me: string) => (await (await db()).getAllFromIndex("messages", "byStar", me)).filter((m) => !m.deleted).sort((a, b) => b.ts - a.ts);

async function save(group: string, docs: Doc[]) {
  if (!docs.length) return;
  const tx = (await db()).transaction("messages", "readwrite");
  for (const d of docs) void tx.store.put(toMessage(d, group));
  await tx.done;
}
/** A message just sent: shown at once, also offline; the server's copy replaces it. */
export const putLocal = (m: Message) => write(async () => { await (await db()).put("messages", { ...m, pending: true }); changed(m.group); });
/** I was taken out of a group: drop its messages from this device. */
export const dropGroup = (group: string) => write(async () => {
  const tx = (await db()).transaction(["messages", "sync"], "readwrite");
  let c = await tx.objectStore("messages").index("byTime").openCursor(range(group, 0));
  while (c) { await c.delete(); c = await c.continue(); }
  await tx.objectStore("sync").delete(group);
  await tx.done;
  changed(group);
});

async function page(group: string, upTo?: number): Promise<{ docs: Doc[]; full: boolean }> {
  const q: QueryConstraint[] = upTo === undefined ? [] : [where("ts", "<=", fromMicros(upTo))];
  const { docs } = await getDocsFromServer(query(messagesRef(group), ...q, orderBy("ts", "desc"), limit(PAGE)));
  // My own messages still being sent have no server time yet: they are saved already and mark nothing.
  return { docs: docs.filter((d) => d.get("ts")), full: docs.length >= PAGE };
}

/** First time on this device: the newest page. Throws offline. */
export async function start(group: string) {
  if (await isStarted(group)) return;
  const { docs, full } = await page(group);
  await write(async () => {
    await save(group, docs);
    // The newest message's time is safe to listen from: never later than this download.
    await (await db()).put("sync", { group, mark: docs.length ? time(docs[0]) : 0, from: full && docs.length ? time(docs[docs.length - 1]) : 0 });
    changed(group);
  });
}

/** Makes sure [count] messages are saved, downloading older pages. Throws offline. */
export async function fill(group: string, count: number) {
  for (;;) {
    const d = await db(), from = (await d.get("sync", group))?.from;
    if (!from || (await d.countFromIndex("messages", "byTime", range(group, from))) >= count) return;
    // Pages overlap by the message at [from], so messages with the same time aren't skipped.
    const { docs, full } = await page(group, from);
    await write(async () => {
      await save(group, docs);
      const tx = d.transaction("sync", "readwrite"), s = await tx.store.get(group);
      if (s) await tx.store.put({ ...s, from: Math.min(s.from, full && docs.length ? Math.min(time(docs[docs.length - 1]), from - 1) : 0) });
      await tx.done;
      changed(group);
    });
  }
}

/** New and changed messages, for as long as the app is open. Call after [start]. */
export async function live(group: string, failed: (e: Error) => void): Promise<Unsubscribe> {
  const s = await (await db()).get("sync", group);
  if (!s) return () => {};
  return onSnapshot(
    query(messagesRef(group), where("updatedAt", ">=", fromMicros(Math.max(0, s.mark - OVERLAP))), orderBy("updatedAt")),
    { includeMetadataChanges: true },
    (snap) => {
      const changes = snap.docChanges({ includeMetadataChanges: true });
      const sent = snap.metadata.fromCache ? [] : snap.docs.filter((d) => !d.metadata.hasPendingWrites && d.get("updatedAt"));
      const newest = sent.reduce((m, d) => Math.max(m, micros(d.get("updatedAt"))), 0);
      if (!changes.length && !newest) return;
      void write(async () => {
        const d = await db();
        await save(group, changes.filter((c) => c.type !== "removed").map((c) => c.doc));
        for (const c of changes) {
          // Gone from the server: either refused there (never sent), or its 30 days are over and this copy stays.
          if (c.type !== "removed") continue;
          const m = await d.get("messages", [group, c.doc.id]);
          if (m && (m.pending || !expired(m))) await d.delete("messages", [group, m.id]);
        }
        const row = await d.get("sync", group);
        if (row && newest > row.mark) await d.put("sync", { ...row, mark: newest });
        if (changes.length) changed(group);
      });
    },
    failed,
  );
}

/** Once per device: my stars from before, wherever they are in the history. */
export async function loadStars(groups: string[], me: string) {
  for (const g of groups) {
    const { docs } = await getDocsFromServer(query(messagesRef(g), where("starredBy", "array-contains", me)));
    await write(() => save(g, docs));
  }
}

/** Runs [f] until it works or [stopped], waiting 2 s, 4 s ... up to 30 s between tries. */
export async function retrying(f: () => Promise<void>, stopped: () => boolean) {
  for (let wait = 2000; !stopped(); wait = Math.min(wait * 2, 30_000)) {
    try { return await f(); } catch (e) { console.warn("will try again", e); }
    await new Promise((r) => setTimeout(r, wait));
  }
}
