import { doc, serverTimestamp, setDoc } from "firebase/firestore";
import { getDownloadURL, ref, uploadBytesResumable } from "firebase/storage";
import { db, type OutRow } from "./db";
import { fs, messagesRef, nowMicros, storage, uid } from "./firebase";
import { shrink, videoInfo } from "./media";
import { putLocal } from "./messageStore";
import { MAX_FILE, type Media, type Message, type MsgType, type Reply } from "./model";
import { me } from "./session";
import { say, Store } from "./store";

/** Files being sent, newest first, as bubbles in the chat. The files themselves wait in the local database. */
export const outgoing = new Store<Message[]>([]);
const update = (id: string, p: Partial<Message>) => outgoing.set(outgoing.value.map((m) => (m.id === id ? { ...m, ...p } : m)));

function bubble(r: OutRow): Message {
  const media: Media = { url: "", thumb: "", name: r.name, size: r.file.size, mime: r.file.type, w: r.w, h: r.h, ms: r.ms };
  return {
    id: r.id, group: r.group, from: uid(), name: me.value?.name ?? "", type: r.type, text: "", ts: r.ts, starredBy: [], deleted: false, media,
    ...(r.reply && { reply: r.reply }), pending: true, progress: 0, failed: r.failed, localUrl: URL.createObjectURL(r.type === "video" && r.thumb ? r.thumb : r.file),
  };
}

export function sendText(group: string, text: string, reply?: Reply) {
  const ref = doc(messagesRef(group)), m = { from: uid(), name: me.value!.name, type: "text" as const, text: text.trim(), starredBy: [], deleted: false, ...(reply && { reply }) };
  if (!m.text) return;
  void putLocal({ ...m, id: ref.id, group, ts: nowMicros() });
  // Offline this waits in Firestore's own queue, also through a restart.
  setDoc(ref, { ...m, ts: serverTimestamp(), updatedAt: serverTimestamp(), starred: false, hasMedia: false })
    .catch((e) => { console.warn("send", e); say("A message couldn't be sent"); });
}

/** Moving pictures would stop moving if made smaller. */
async function original(file: Blob) {
  const i = await createImageBitmap(file).catch(() => undefined);
  return i && { blob: file, width: i.width, height: i.height };
}
export const typeOf = (f: Blob): MsgType => (f.type.startsWith("image/") && f.type !== "image/svg+xml" ? "image" : f.type.startsWith("video/") ? "video" : "file");
export async function sendFile(group: string, type: MsgType, file: Blob, name: string, more: { ms?: number; reply?: Reply } = {}) {
  const row: OutRow = { id: doc(messagesRef(group)).id, group, ts: nowMicros(), type, file, name: name.slice(-200) || "file", w: 0, h: 0, ms: 0, tried: false, ...more };
  try {
    if (type === "image") {
      // Smaller copy: a phone photo goes from about 4 MB to 0.4 MB. If the browser can't read it, send it as a file.
      const s = file.type === "image/gif" ? await original(file) : await shrink(file).catch(() => undefined);
      if (s) Object.assign(row, { file: s.blob, w: s.width, h: s.height }); else row.type = "file";
    } else if (type === "video") {
      const v = await videoInfo(file).catch(() => undefined);
      if (v) Object.assign(row, { w: v.width, h: v.height, ms: v.durationMs, thumb: v.thumb });
    }
    if (row.file.size > MAX_FILE) return say(`Files can be up to ${MAX_FILE / 1e6} MB`);
    await (await db()).put("outbox", row);
  } catch (e) { console.warn("outbox", e); return say("Couldn't read this file"); }
  outgoing.set([bubble(row), ...outgoing.value]);
  kick();
}
export async function retry(id: string) {
  const d = await db(), r = await d.get("outbox", id);
  if (r) await d.put("outbox", { ...r, failed: undefined });
  update(id, { failed: undefined, progress: 0 });
  kick();
}
export async function discard(id: string) {
  cancelled.add(id);
  await (await db()).delete("outbox", id);
  forget(id);
}
const cancelled = new Set<string>();
function forget(id: string) {
  const m = outgoing.value.find((x) => x.id === id);
  outgoing.set(outgoing.value.filter((x) => x.id !== id));
  if (m?.localUrl) setTimeout(() => URL.revokeObjectURL(m.localUrl!), 30_000);
}

let started = false, again = 0;
export function startOutbox() {
  if (started) return;
  started = true;
  void db().then((d) => d.getAllFromIndex("outbox", "byTime")).then((rows) => {
    const have = new Set(outgoing.value.map((m) => m.id));
    outgoing.set([...outgoing.value, ...rows.filter((r) => !have.has(r.id)).reverse().map(bubble)]);
    kick();
  });
  addEventListener("online", kick);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) kick(); });
}

/** Sends what is waiting, one file at a time and in one tab only. */
let running = false;
function kick() {
  clearTimeout(again);
  if (running || !navigator.onLine) return;
  running = true;
  const work = async () => {
    for (;;) {
      const row = (await (await db()).getAllFromIndex("outbox", "byTime")).find((r) => !r.failed);
      if (!row) return;
      try { await send(row); } catch (e) {
        const code = (e as { code?: string }).code ?? "";
        console.warn("upload", row.id, code, e);
        if (cancelled.has(row.id)) continue;
        // Refused by the rules: trying again won't help until something changes.
        if (code !== "storage/unauthorized") { again = window.setTimeout(kick, 30_000); return; }
        const failed = "Not sent. The shared storage may be full for a moment";
        await (await db()).put("outbox", { ...row, tried: true, failed });
        update(row.id, { failed, progress: undefined });
      }
    }
  };
  const locked = navigator.locks ? navigator.locks.request("outbox", work) : work();
  void Promise.resolve(locked).catch((e) => console.warn("outbox", e)).finally(() => { running = false; });
}

async function send(r: OutRow) {
  const d = await db(), base = `media/${r.group}/${uid()}/${r.id}`;
  if (!r.tried) await d.put("outbox", { ...r, tried: true });
  const ext = r.name.match(/\.[A-Za-z0-9]{1,8}$/)?.[0] ?? "";
  const thumb = r.thumb ? await upload(`${base}/thumb.jpg`, r.thumb, r) : "";
  const url = await upload(`${base}/file${r.file.type === "image/jpeg" ? ".jpg" : ext}`, r.file, r, (p) => update(r.id, { progress: p }));
  if (cancelled.has(r.id)) return; // the server removes files without a message
  const media: Media = { url, thumb, name: r.name, size: r.file.size, mime: r.file.type || "application/octet-stream", w: r.w, h: r.h, ms: Math.round(r.ms) };
  const m = { from: uid(), name: me.value!.name, type: r.type, text: "", starredBy: [], deleted: false, media, ...(r.reply && { reply: r.reply }) };
  await putLocal({ ...m, id: r.id, group: r.group, ts: nowMicros() });
  setDoc(doc(fs, "groups", r.group, "messages", r.id), { ...m, ts: serverTimestamp(), updatedAt: serverTimestamp(), starred: false, hasMedia: true })
    .catch((e) => { console.warn("send", e); say("A file couldn't be sent"); });
  await d.delete("outbox", r.id);
  forget(r.id);
}
async function upload(path: string, blob: Blob, r: OutRow, progress?: (p: number) => void): Promise<string> {
  const at = ref(storage, path);
  // An earlier try may have got this far; files can't be replaced.
  if (r.tried) { const url = await getDownloadURL(at).catch(() => ""); if (url) return url; }
  const task = uploadBytesResumable(at, blob, { contentType: blob.type || "application/octet-stream", cacheControl: "private, max-age=31536000, immutable" });
  task.on("state_changed", (s) => { if (cancelled.has(r.id)) task.cancel(); progress?.(s.bytesTransferred / Math.max(1, s.totalBytes)); }, () => {});
  await task;
  return getDownloadURL(at);
}
