// Made-up family for the LOCAL emulators: node dev/seed.mjs. Refuses to touch anything but this computer.
import { createRequire } from "node:module";
process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8086";
process.env.FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:9098";
process.env.FIREBASE_STORAGE_EMULATOR_HOST = "127.0.0.1:9198";
const need = createRequire(new URL("../../functions/index.js", import.meta.url));
const { initializeApp } = need("firebase-admin/app");
export const { Timestamp } = need("firebase-admin/firestore");
initializeApp({ projectId: "demo-saini-talk", storageBucket: "demo-saini-talk.appspot.com" });
export const db = need("firebase-admin/firestore").getFirestore();
export const auth = need("firebase-admin/auth").getAuth();
export const bucket = need("firebase-admin/storage").getStorage().bucket();
export const PASSWORD = "family-test"; // only exists on the emulators
export const ALL = ["kiyansh", "kunal", "samrat", "gurvikaa", "home"];

export async function person(id, name, more = {}) {
  await auth.createUser({ uid: id, email: `${id}@example.com`, password: PASSWORD }).catch((e) => { if (!/exists/.test(e.message + e.code)) throw e; });
  await db.doc("members/" + id).set({ name, status: "approved", role: "member", groups: ALL, createdAt: Timestamp.now(), approvedAt: Timestamp.fromMillis(Date.now() - 40 * 86400e3), ...more });
  await db.doc("private/" + id).set({ email: `${id}@example.com`, tokens: [], muted: [], reads: {} });
}
export const message = (group, id, from, name, text, minutesAgo, more = {}) => {
  const at = Timestamp.fromMillis(Date.now() - minutesAgo * 60e3);
  return db.doc(`groups/${group}/messages/${id}`).set({ from, name, type: "text", text, ts: at, updatedAt: at, starred: false, starredBy: [], deleted: false, hasMedia: false, ...more });
};
/** Sets the storage counter once the functions have finished counting earlier uploads, which would change it again. */
export async function quota(bytes) {
  const ref = db.doc("system/storage"), time = async () => (await ref.get()).updateTime?.toMillis() ?? 0;
  for (let last = -1, now = await time(), quiet = 0; quiet < 4; last = now, now = await time()) { quiet = now === last ? quiet + 1 : 0; await new Promise((r) => setTimeout(r, 250)); }
  await ref.set({ bytes });
}
export async function wipe() {
  await fetch("http://127.0.0.1:8086/emulator/v1/projects/demo-saini-talk/databases/(default)/documents", { method: "DELETE" });
  await fetch("http://127.0.0.1:9098/emulator/v1/projects/demo-saini-talk/accounts", { method: "DELETE", headers: { Authorization: "Bearer owner" } });
  await Promise.all((await bucket.getFiles())[0].map((f) => f.delete()));
  await db.doc("system/storage").set({ bytes: 0 });
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  await wipe();
  await Promise.all([person("anna", "Anna", { role: "admin" }), person("ben", "Ben"), person("cara", "Cara", { groups: ["home", "kunal"] }), person("dev", "Dev", { status: "waiting", groups: [] })]);
  const H = 60, D = 24 * H;
  await Promise.all([
    message("home", "h1", "ben", "Ben", "Is everyone coming for dinner on Sunday?", 2 * D + 30),
    message("home", "h2", "cara", "Cara", "Yes! We will bring dessert 🍰", 2 * D + 10),
    message("home", "h3", "anna", "Anna", "Lovely. Table is booked for 7:30, details at https://example.com/table", D + 40, { starred: true, starredBy: ["anna"] }),
    message("home", "h4", "ben", "Ben", "Can someone pick up Nani on the way?", 50),
    message("home", "h5", "cara", "Cara", "I can do that", 45, { reply: { id: "h4", from: "ben", name: "Ben", text: "Can someone pick up Nani on the way?" } }),
    message("home", "h6", "ben", "Ben", "🙏❤️", 44),
    message("kunal", "k1", "cara", "Cara", "Happy birthday Kunal! 🎂", 3 * H), message("kunal", "k2", "ben", "Ben", "Photos soon", 2 * H),
    message("samrat", "s1", "anna", "Anna", "Exam went well 👍", D),
    message("kiyansh", "y1", "ben", "Ben", "First day of school today", 5 * D),
    ...Array.from({ length: 180 }, (_, i) => message("gurvikaa", "g" + i, i % 3 ? "ben" : "cara", i % 3 ? "Ben" : "Cara", `Message number ${i + 1}`, (180 - i) * 45)),
  ]);
  console.log(`Ready: anna (admin), ben, cara, dev (waiting) @example.com, password ${PASSWORD}`);
  process.exit(0);
}
