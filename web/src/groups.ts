import { arrayUnion, collection, deleteField, doc, getDoc, onSnapshot, serverTimestamp, updateDoc, writeBatch } from "firebase/firestore";
import { kvGet, kvPut } from "./db";
import { fs, memberRef, uid } from "./firebase";
import { onlyPicture } from "./pictures";
import { say, Store } from "./store";

/**
 * The groups: groups/{id} with name, order, photo, deleted. Admins create, rename and delete them. Who is in which is in members/{uid}.groups.
 * A deleted one keeps its document, so the server knows what to clear away and the first five never come back by themselves.
 */
export interface Group { id: string; name: string; order: number; photo?: string; /** Has its document. */ stored?: boolean }
export const MAX_GROUPS = 20; // each one is one more thing every phone listens to
const FIRST: Group[] = ["Kiyansh", "Kunal", "Samrat", "Gurvikaa", "Home"].map((name, order) => ({ id: name.toLowerCase(), name, order }));
/** The first five until the server's list is known. */
export const groupList = new Store<Group[]>(FIRST);
export const groupOf = (id: string) => groupList.value.find((g) => g.id === id);

const ref = (id: string) => doc(fs, "groups", id);
export async function knownGroups() { const l = await kvGet<Group[]>("groups"); if (l) groupList.set(l); }
export function followGroups(admin: () => boolean): () => void {
  let tried = false;
  return onSnapshot(collection(fs, "groups"), (s) => {
    if (s.empty) {
      // Before there were documents. The first admin to open the app writes them, with the pictures set until then.
      if (!s.metadata.fromCache && admin() && !tried) { tried = true; void writeFirst().catch((e) => console.warn("groups", e)); }
      return;
    }
    const all = s.docs.filter((d) => !d.get("deleted")).map((d): Group => ({ id: d.id, name: String(d.get("name")), order: Number(d.get("order")), photo: onlyPicture(d.get("photo")), stored: true }));
    groupList.set(all.sort((a, b) => a.order - b.order));
    if (!s.metadata.fromCache) void kvPut("groups", all);
  }, (e) => console.warn("groups", e));
}
async function writeFirst() {
  const old = (await getDoc(doc(fs, "system", "pictures"))).data() ?? {}, b = writeBatch(fs);
  for (const g of FIRST) { const photo = onlyPicture(old[g.id]); b.set(ref(g.id), { name: g.name, order: g.order, deleted: false, ...(photo && { photo }) }); }
  await b.commit();
}

/** Why a group can't be called that. */
export function badName(name: string, except?: string): string | undefined {
  const n = name.trim().toLowerCase();
  if (groupList.value.some((g) => g.id !== except && g.name.toLowerCase() === n)) return "There is already a group with this name";
}
const saving = async (f: () => Promise<unknown>, failed: string) => {
  if (!navigator.onLine) { say("You're offline"); return false; }
  try { await f(); return true; } catch (e) { console.warn("group", e); say(failed); return false; }
};
/** With me and [people] in it. Its id, or undefined if it didn't work. */
export async function createGroup(name: string, people: string[]): Promise<string | undefined> {
  const id = doc(collection(fs, "groups")).id, b = writeBatch(fs);
  b.set(ref(id), { name: name.trim(), order: Date.now(), deleted: false });
  for (const p of new Set([uid(), ...people])) b.update(memberRef(p), { groups: arrayUnion(id) });
  return (await saving(() => b.commit(), "Couldn't create the group")) ? id : undefined;
}
export const renameGroup = (id: string, name: string) => saving(() => updateDoc(ref(id), { name: name.trim() }), "Couldn't save the name");
export const setGroupPicture = (id: string, photo?: string) => updateDoc(ref(id), { photo: photo ?? deleteField() });
/** The server then removes everyone from it, and its messages and files (functions/cleanup.js, purgeGroup). */
export const deleteGroup = (id: string) => saving(() => updateDoc(ref(id), { deleted: true, deletedAt: serverTimestamp() }), "Couldn't delete the group");
