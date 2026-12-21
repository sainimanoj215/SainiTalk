// What the security rules allow and refuse, on the LOCAL emulators.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { deleteApp, initializeApp } from "firebase/app";
import { connectAuthEmulator, getAuth, signInWithEmailAndPassword } from "firebase/auth";
import {
  arrayRemove, arrayUnion, collection, connectFirestoreEmulator, deleteDoc, deleteField, doc, getDoc, getDocs, getFirestore, serverTimestamp, setDoc, setLogLevel, Timestamp, updateDoc,
} from "firebase/firestore";
import { connectStorageEmulator, deleteObject, getDownloadURL, getStorage, listAll, ref, uploadBytes } from "firebase/storage";
import { db, message, PASSWORD, person, quota, auth as admin } from "./seed.mjs";

setLogLevel("silent");
const apps = {}, run = "r" + Date.now().toString(36);
async function as(id) {
  const app = initializeApp({ apiKey: "demo", projectId: "demo-saini-talk", storageBucket: "demo-saini-talk.appspot.com" }, id);
  const auth = getAuth(app), fs = getFirestore(app), st = getStorage(app);
  connectAuthEmulator(auth, "http://127.0.0.1:9098", { disableWarnings: true });
  connectFirestoreEmulator(fs, "127.0.0.1", 8086); connectStorageEmulator(st, "127.0.0.1", 9198);
  st.maxUploadRetryTime = 3000;
  if (id !== "nobody") await signInWithEmailAndPassword(auth, id + "@example.com", PASSWORD);
  return (apps[id] = { app, fs, st });
}
const no = (p, what) => assert.rejects(p, (e) => /permission-denied|unauthorized/.test(e.code), what);
const msg = (from, name, more = {}) => ({ from, name, type: "text", text: "hi", ts: serverTimestamp(), updatedAt: serverTimestamp(), starred: false, starredBy: [], deleted: false, hasMedia: false, ...more });
const media = { url: "http://x/y", thumb: "", name: "a.jpg", size: 1, mime: "image/jpeg", w: 1, h: 1, ms: 0 };
const at = (who, id, group = "home") => doc(apps[who].fs, "groups", group, "messages", run + id);
const now = { updatedAt: serverTimestamp() };

before(async () => {
  await Promise.all([person("r_admin", "Boss", { role: "admin" }), person("r_ben", "Ben"), person("r_cara", "Cara", { groups: ["home"] }), person("r_wait", "Wait", { status: "waiting", groups: [] }), person("r_out", "Out", { status: "blocked", groups: ["home"] })]);
  await admin.createUser({ uid: "r_new", email: "r_new@example.com", password: PASSWORD }).catch(() => {});
  await db.doc("members/r_new").delete(); await db.doc("private/r_new").delete();
  await Promise.all(["r_admin", "r_ben", "r_cara", "r_wait", "r_out", "r_new", "nobody"].map(as));
  await quota(0);
});
after(async () => { await quota(0); await Promise.all(Object.values(apps).map((a) => deleteApp(a.app))); process.exit(process.exitCode ?? 0); });

test("only approved members of a group read it", async () => {
  await message("kunal", run + "k", "r_ben", "Ben", "private", 1);
  await getDocs(collection(apps.r_ben.fs, "groups/kunal/messages"));
  for (const who of ["r_cara", "r_wait", "r_out", "r_new", "nobody"]) await no(getDocs(collection(apps[who].fs, "groups/kunal/messages")), who);
  for (const who of ["r_wait", "r_out", "nobody"]) { await no(getDoc(at(who, "k", "kunal")), who); await no(getDoc(doc(apps[who].fs, "system/storage")), who); }
});

test("members write only as themselves, with server times", async () => {
  await setDoc(at("r_ben", "1"), msg("r_ben", "Ben"));
  await no(setDoc(at("r_ben", "2"), msg("r_cara", "Cara")), "as someone else");
  await no(setDoc(at("r_ben", "2"), msg("r_ben", "Papa")), "false name");
  await no(setDoc(at("r_ben", "2"), msg("r_ben", "Ben", { ts: Timestamp.fromMillis(1e12) })), "false time");
  await no(setDoc(at("r_ben", "2"), msg("r_ben", "Ben", { text: "x".repeat(4001) })), "too long");
  await no(setDoc(at("r_ben", "2"), msg("r_ben", "Ben", { starred: true, starredBy: ["r_ben"] })), "born starred");
  await no(setDoc(at("r_ben", "2"), msg("r_ben", "Ben", { type: "image", hasMedia: false, media })), "media hidden from the clean-up");
  await no(setDoc(at("r_ben", "2"), msg("r_ben", "Ben", { type: "image", hasMedia: true, media: { ...media, url: "javascript:alert(1)" } })), "script link");
  await no(setDoc(at("r_ben", "2"), msg("r_ben", "Ben", { extra: 1 })), "unknown field");
  await no(setDoc(at("r_cara", "2", "kunal"), msg("r_cara", "Cara")), "other group");
  await no(setDoc(at("r_wait", "2"), msg("r_wait", "Wait")), "not approved");
  await setDoc(at("r_ben", "img"), msg("r_ben", "Ben", { type: "image", text: "", hasMedia: true, media, reply: { id: "1", from: "r_ben", name: "Ben", text: "hi" } }));
});

test("stars: only my own, and `starred` always tells the truth", async () => {
  const star = (who, on, starred = on) => updateDoc(at(who, "1"), { starredBy: on ? arrayUnion(who) : arrayRemove(who), starred, ...now });
  await star("r_cara", true); await star("r_ben", true);
  await no(star("r_ben", false, false), "says unstarred while Cara's star is left");
  await no(updateDoc(at("r_ben", "1"), { starredBy: [], starred: false, ...now }), "removing Cara's star");
  await star("r_ben", false, true);
  await no(updateDoc(at("r_ben", "1"), { starredBy: arrayUnion("r_admin"), ...now }), "star for someone else");
  await no(updateDoc(at("r_ben", "1"), { starredBy: arrayUnion("r_ben"), starred: true }), "without updatedAt other devices would miss it");
  await updateDoc(at("r_admin", "1"), { starredBy: [], starred: false, ...now });
});

test("a message can't be changed, and only its sender empties it", async () => {
  const gone = { deleted: true, text: "", hasMedia: false, media: deleteField(), mediaGone: deleteField(), reply: deleteField(), starred: false, starredBy: [], ...now };
  await no(updateDoc(at("r_ben", "1"), { text: "changed", ...now }));
  for (const who of ["r_cara", "r_admin"]) await no(updateDoc(at(who, "img"), gone), who);
  await no(deleteDoc(at("r_ben", "img")));
  await no(updateDoc(at("r_ben", "img"), { ...gone, media: { ...media, url: "http://x/z" } }));
  await updateDoc(at("r_ben", "img"), gone);
  await no(updateDoc(at("r_cara", "img"), { starredBy: arrayUnion("r_cara"), starred: true, ...now }), "starring a deleted one");
});

test("joining: nobody lets themselves in", async () => {
  const mine = doc(apps.r_new.fs, "members/r_new"), ask = { name: "New", status: "waiting", role: "member", groups: [], createdAt: serverTimestamp() };
  await no(setDoc(mine, { ...ask, status: "approved" })); await no(setDoc(mine, { ...ask, role: "admin" })); await no(setDoc(mine, { ...ask, groups: ["home"] }));
  await no(setDoc(doc(apps.r_new.fs, "members/other"), ask));
  await setDoc(mine, ask);
  await no(updateDoc(mine, { status: "approved" }));
  await no(updateDoc(doc(apps.r_ben.fs, "members/r_new"), { status: "approved", groups: ["home"] }));
  await no(updateDoc(doc(apps.r_ben.fs, "members/r_ben"), { role: "admin" }));
  await no(updateDoc(doc(apps.r_admin.fs, "members/r_admin"), { role: "member" }), "the last admin");
  const boss = doc(apps.r_admin.fs, "members/r_admin"), had = (await getDoc(boss)).get("groups");
  await no(updateDoc(boss, { status: "blocked" })); await no(updateDoc(boss, { groups: ["secret"] })); await no(updateDoc(boss, { groups: ["home"], role: "member" }));
  await updateDoc(boss, { groups: ["home", "kunal"] }); await updateDoc(boss, { groups: had });
  await no(updateDoc(doc(apps.r_ben.fs, "members/r_ben"), { groups: ["home", "kunal", "samrat"] }), "a member's own groups");
  await no(updateDoc(doc(apps.r_admin.fs, "members/r_new"), { groups: ["secret"] }));
  await updateDoc(doc(apps.r_admin.fs, "members/r_new"), { status: "approved", groups: ["home"], approvedAt: serverTimestamp() });
  await getDocs(collection(apps.r_new.fs, "groups/home/messages"));
  await updateDoc(mine, { name: "Newer" });
  await no(getDocs(collection(apps.r_out.fs, "members")));
});

test("e-mail, devices and read marks are private", async () => {
  await getDoc(doc(apps.r_ben.fs, "private/r_ben")); await getDoc(doc(apps.r_admin.fs, "private/r_ben"));
  await no(getDoc(doc(apps.r_cara.fs, "private/r_ben"))); await no(getDocs(collection(apps.r_cara.fs, "private")));
  await updateDoc(doc(apps.r_ben.fs, "private/r_ben"), { "reads.home": 5, muted: ["home"] });
  await no(updateDoc(doc(apps.r_ben.fs, "private/r_ben"), { email: "papa@example.com" }));
  await no(updateDoc(doc(apps.r_admin.fs, "private/r_ben"), { tokens: ["x"] }));
  await no(setDoc(doc(apps.r_ben.fs, "system/storage"), { bytes: 0 }));
});

test("files: only into my group, as me, never replaced, listed or deleted", async () => {
  const file = (who, path) => ref(apps[who].st, "media/" + path), bytes = new Uint8Array(100);
  const mine = file("r_cara", `home/r_cara/${run}/a.jpg`);
  await uploadBytes(mine, bytes);
  await getDownloadURL(file("r_ben", `home/r_cara/${run}/a.jpg`));
  await no(uploadBytes(mine, bytes), "replace"); await no(deleteObject(mine), "delete"); await no(listAll(file("r_cara", "home")), "list");
  await no(uploadBytes(file("r_cara", `home/r_ben/${run}/a.jpg`), bytes)); await no(uploadBytes(file("r_cara", `kunal/r_cara/${run}/a.jpg`), bytes));
  await no(uploadBytes(ref(apps.r_cara.st, "other/a.jpg"), bytes));
  for (const who of ["r_wait", "r_out", "nobody"]) { await no(getDownloadURL(file(who, `home/r_cara/${run}/a.jpg`)), who); await no(uploadBytes(file(who, `home/${who}/${run}/a.jpg`), bytes), who); }
});

test("uploads stop before 4.9 GB and above 50 MB a file", async () => {
  let n = 0;
  const up = (size) => uploadBytes(ref(apps.r_cara.st, `media/home/r_cara/${run}q${n++}/a.bin`), new Uint8Array(size));
  await quota(4.9e9 - 1000); await no(up(1100)); await up(900);
  await quota(0); await no(up(50e6 + 1)); await up(50e6);
});
