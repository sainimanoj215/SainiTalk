import type { DocumentData, DocumentSnapshot } from "firebase/firestore";
import { micros } from "./firebase";

/** Same numbers as the server (functions/cleanup.js, storage.rules). */
export const KEEP_DAYS = 30, MAX_FILE = 50e6, STORAGE_FREE = 5e9, STORAGE_MAX = 4.8e9;

export interface Member {
  id: string; name: string; status: "waiting" | "approved" | "blocked"; role: "member" | "admin"; groups: string[]; approvedAt: number;
}
export function toMember(s: DocumentSnapshot<DocumentData>): Member {
  const d = s.data({ serverTimestamps: "estimate" })!;
  return { id: s.id, name: d.name, status: d.status, role: d.role,
    // May name groups that are gone, or mistyped: the first admin's entry is typed by hand in the console. Compare with groupList.
    groups: Array.isArray(d.groups) ? d.groups.filter((g) => typeof g === "string") : [], approvedAt: d.approvedAt ? micros(d.approvedAt) : 0 };
}

export type MsgType = "text" | "image" | "video" | "voice" | "file";
export interface Media { url: string; thumb: string; name: string; size: number; mime: string; w: number; h: number; ms: number }
export interface Reply { id: string; from: string; name: string; text: string }
export interface Message {
  id: string; group: string; from: string; name: string; type: MsgType; text: string; ts: number;
  starredBy: string[]; deleted: boolean; media?: Media; mediaGone?: boolean; reply?: Reply;
  /** Only on this device: still being sent, and for files how far, a local copy, or why it stopped. */
  pending?: boolean; progress?: number; localUrl?: string; failed?: string;
}
export function toMessage(s: DocumentSnapshot<DocumentData>, group: string): Message {
  const d = s.data({ serverTimestamps: "estimate" })!;
  return {
    id: s.id, group, from: d.from, name: d.name, type: d.type, text: d.text ?? "", ts: micros(d.ts), starredBy: d.starredBy ?? [], deleted: !!d.deleted,
    ...(d.media && { media: d.media }), ...(d.mediaGone && { mediaGone: true }), ...(d.reply && { reply: d.reply }),
    ...(s.metadata.hasPendingWrites && { pending: true }),
  };
}

export function preview(m: Message): string {
  if (m.deleted) return "This message was deleted";
  switch (m.type) {
    case "image": return "📷 Photo";
    case "video": return "🎥 Video";
    case "voice": return "🎤 Voice message";
    case "file": return "📄 " + (m.media?.name || "File");
    default: return m.text;
  }
}
/** Older than the server keeps it: only this device's copy is left. */
export const expired = (m: Message) => !m.starredBy.length && Date.now() - m.ts / 1000 > KEEP_DAYS * 86_400_000;
export const hasFile = (m: Message) => !!m.media && !m.deleted && !m.mediaGone;
/** Links come from other people's messages: never anything but a web address. */
export const safeUrl = (u?: string) => (u && /^https?:\/\//.test(u) ? u : "");
