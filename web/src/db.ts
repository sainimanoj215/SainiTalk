import { deleteDB, openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { Message, MsgType, Reply } from "./model";

/**
 * How far a group is saved. [from]: everything from here up to now is saved without gaps (0 = from the very start).
 * [mark]: time of the newest change received from the server; listening resumes there.
 */
export interface SyncRow { group: string; from: number; mark: number }
/** A photo, video, voice note or file waiting to be sent. It survives closing the app. */
export interface OutRow {
  id: string; group: string; ts: number; type: MsgType; file: Blob; thumb?: Blob; name: string; w: number; h: number; ms: number;
  reply?: Reply; tried: boolean; failed?: string;
}

interface Schema extends DBSchema {
  messages: { key: [string, string]; value: Message; indexes: { byTime: [string, number]; byStar: string } };
  sync: { key: string; value: SyncRow };
  outbox: { key: string; value: OutRow; indexes: { byTime: number } };
  kv: { key: string; value: unknown };
}

const NAME = "saini-talk";
let opened: Promise<IDBPDatabase<Schema>> | undefined;

/** The browser's local database (IndexedDB): messages, files waiting to be sent, and small notes to self. */
export const db = () =>
  (opened ??= openDB<Schema>(NAME, 1, {
    upgrade(d) {
      const m = d.createObjectStore("messages", { keyPath: ["group", "id"] });
      m.createIndex("byTime", ["group", "ts"]);
      m.createIndex("byStar", "starredBy", { multiEntry: true });
      d.createObjectStore("sync", { keyPath: "group" });
      d.createObjectStore("outbox", { keyPath: "id" }).createIndex("byTime", "ts");
      d.createObjectStore("kv");
    },
    blocking() { void opened?.then((x) => x.close()); opened = undefined; }, // another tab signed out
    terminated() { opened = undefined; },
  }));

/** Signing out: nothing of this account stays on the device. */
export async function wipe() {
  if (opened) (await opened).close();
  opened = undefined;
  await deleteDB(NAME);
}
export const kvGet = async <T>(k: string) => (await (await db()).get("kv", k)) as T | undefined;
export const kvPut = async (k: string, v: unknown) => { await (await db()).put("kv", v, k); };
