// What the security rules allow and refuse, on the LOCAL emulators.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { deleteApp, initializeApp } from "firebase/app";
import { connectAuthEmulator, getAuth, signInWithEmailAndPassword } from "firebase/auth";
import {
  arrayRemove, arrayUnion, collection, connectFirestoreEmulator, deleteDoc, deleteField, doc, getDoc, getDocs, getFirestore, query, serverTimestamp, setDoc, setLogLevel, Timestamp, updateDoc, where,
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
  await no(updateDoc(boss, { status: "blocked" })); await no(updateDoc(boss, { groups: "home" }), "not a list"); await no(updateDoc(boss, { groups: Array(61).fill("x") }), "too many"); await no(updateDoc(boss, { groups: ["home"], role: "member" }));
  await updateDoc(boss, { groups: ["home", "kunal"] }); await updateDoc(boss, { groups: had });
  await no(updateDoc(doc(apps.r_ben.fs, "members/r_ben"), { groups: ["home", "kunal", "samrat"] }), "a member's own groups");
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

test("calls: only the two people see one, and each changes only their own part", async () => {
  const ref = (who, id = run + "call") => doc(apps[who].fs, "calls", id), step = (k, n = 1) => ({ n, k, sdp: "v=0" });
  const call = { from: "r_ben", to: "r_cara", name: "Ben", toName: "Cara", group: "home", video: false, state: "ringing", open: ["r_ben", "r_cara"], offer: step("a"), ts: serverTimestamp() };
  for (const [what, bad] of Object.entries({ "as someone else": { from: "r_cara", to: "r_ben" }, "another name": { name: "Boss" }, "wrong other name": { toName: "Boss" }, "a third person": { open: ["r_ben", "r_cara", "r_admin"] }, "not in this group": { group: "kunal" }, "blocked person": { to: "r_out", toName: "Out", open: ["r_ben", "r_out"] }, myself: { to: "r_ben", toName: "Ben", open: ["r_ben", "r_ben"] }, "own time": { ts: Timestamp.now() }, "already on": { state: "on" }, more: { x: 1 } }))
    await no(setDoc(ref("r_ben"), { ...call, ...bad }), what);
  const { offer: _, ...siren } = { ...call, siren: true }; await setDoc(ref("r_ben", run + "siren"), siren); await no(setDoc(ref("r_ben", run + "s2"), { ...siren, siren: false }), "neither call nor siren"); await no(setDoc(ref("r_ben", run + "s3"), { ...siren, group: "kunal" }), "siren outside the group");
  await updateDoc(ref("r_cara", run + "siren"), { state: "on" }); await updateDoc(ref("r_cara", run + "siren"), { state: "ended", open: [] });
  await no(setDoc(ref("r_out"), { ...call, from: "r_out", name: "Out", open: ["r_out", "r_cara"] }), "blocked caller");
  await setDoc(ref("r_ben"), call);
  const mine = (who) => getDocs(query(collection(apps[who].fs, "calls"), where("open", "array-contains", who)));
  assert.equal((await mine("r_cara")).size, 1); assert.equal((await mine("r_admin")).size, 0);
  await no(getDoc(ref("r_admin")), "not called"); await no(getDocs(collection(apps.r_cara.fs, "calls")), "all calls"); await no(mine("r_out"), "blocked");
  await no(updateDoc(ref("r_ben"), { answer: step("b") }), "answering my own call"); await no(updateDoc(ref("r_cara"), { offer: step("b", 2) }), "the other's offer"); await no(updateDoc(ref("r_admin"), { state: "ended", open: [] }), "not called");
  await updateDoc(ref("r_cara"), { state: "on", answer: step("b") });
  await no(updateDoc(ref("r_cara"), { answer: step("c") }), "a second device"); await no(updateDoc(ref("r_cara"), { open: ["r_cara"] }), "throwing someone out"); await no(updateDoc(ref("r_cara"), { video: true }), "the call itself"); await no(deleteDoc(ref("r_ben")), "delete");
  await updateDoc(ref("r_ben"), { offer: step("a", 2) }); await updateDoc(ref("r_cara"), { answer: step("b", 2) });
  await updateDoc(ref("r_cara"), { state: "ended", open: [] }); await no(updateDoc(ref("r_ben"), { state: "on" }), "over is over"); await no(updateDoc(ref("r_ben"), { open: call.open }), "opening it again");
});

test("pictures: only my own", async () => {
  await db.doc("system/pictures").delete();
  const ref = (who) => doc(apps[who].fs, "system/pictures"), p = "data:image/jpeg;base64,/9j/AAAA", set = (who, d) => setDoc(ref(who), d, { merge: true });
  for (const who of ["r_wait", "r_out", "nobody"]) { await no(getDoc(ref(who)), who); await no(set(who, { [who]: p }), who); }
  await no(set("r_ben", { r_cara: p }), "someone else's, first"); await set("r_ben", { r_ben: p }); await set("r_cara", { r_cara: p });
  await no(set("r_ben", { r_cara: p + "x" }), "someone else's"); await no(set("r_admin", { r_ben: p + "x" }), "a member's"); await no(set("r_admin", { home: p }), "a group's is with the group");
  for (const bad of ["https://example.com/a.jpg", "data:text/html;base64,AAAA", 5, "data:image/jpeg;base64," + "A".repeat(40000)]) await no(set("r_ben", { r_ben: bad }), String(bad).slice(0, 30));
  await set("r_ben", { r_ben: deleteField() }); assert.deepEqual(Object.keys((await getDoc(ref("r_ben"))).data()), ["r_cara"]);
});

test("groups: only admins create, rename and delete them; deleted stays deleted", async () => {
  const ref = (who, id = run + "g") => doc(apps[who].fs, "groups", id), good = { name: "Cousins", order: 9, deleted: false }, p = "data:image/jpeg;base64,/9j/AAAA";
  for (const who of ["r_ben", "r_wait", "r_out", "nobody"]) await no(setDoc(ref(who), good), who);
  for (const bad of [{ name: "" }, { name: "x".repeat(41) }, { order: "1" }, { deleted: true }, { photo: "https://x/y.jpg" }, { purged: true }]) await no(setDoc(ref("r_admin"), { ...good, ...bad }), JSON.stringify(bad).slice(0, 40));
  await setDoc(ref("r_admin"), good); await getDocs(collection(apps.r_ben.fs, "groups")); for (const who of ["r_wait", "r_out", "nobody"]) await no(getDocs(collection(apps[who].fs, "groups")), who);
  await updateDoc(ref("r_admin"), { name: "All cousins" }); await updateDoc(ref("r_admin"), { photo: p });
  for (const d of [{ name: "Mine" }, { photo: p + "x" }, { deleted: true }]) await no(updateDoc(ref("r_ben"), d), "a member");
  await no(updateDoc(ref("r_admin"), { purged: true }), "only the server says so"); await no(deleteDoc(ref("r_admin")), "the document stays");
  // The people in it, in the same step. A member can't let himself in.
  await no(updateDoc(doc(apps.r_cara.fs, "members/r_cara"), { groups: arrayUnion(run + "g") }), "lets himself in");
  await updateDoc(doc(apps.r_admin.fs, "members/r_cara"), { groups: arrayUnion(run + "g") }); await setDoc(at("r_cara", "n", run + "g"), msg("r_cara", "Cara")); await no(getDoc(at("r_ben", "n", run + "g")), "not in it");
  await updateDoc(ref("r_admin"), { deleted: true, deletedAt: serverTimestamp() }); await no(updateDoc(ref("r_admin"), { deleted: false }), "back again"); await no(updateDoc(ref("r_admin"), { name: "Again" }), "renamed later");
});
