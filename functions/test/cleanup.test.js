// The clean-up rules, on the LOCAL emulators (npm run emulators in web/). Sizes are 1/1000 of the real ones:
// the limit here is 4.8 MB instead of 4.8 GB. The real numbers are checked in the first test.
process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8086";
process.env.FIREBASE_STORAGE_EMULATOR_HOST = "127.0.0.1:9198";
const test = require("node:test"), assert = require("node:assert/strict");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, Timestamp } = require("firebase-admin/firestore");
const { getStorage } = require("firebase-admin/storage");
const clean = require("../cleanup");

// Its own project, so the running functions and the chat tests don't interfere.
initializeApp({ projectId: "demo-cleanup", storageBucket: "demo-cleanup.appspot.com" });
const db = getFirestore(), bucket = getStorage().bucket();
bucket.getMetadata = async () => [{ cors: [{}] }]; // the emulator has no bucket settings
const DAY = 86400e3, now = Date.now(), KB = 1000, small = { keepDays: 30, max: 4800 * KB, target: 4500 * KB };

let n = 0;
async function message({ days = 0, kb = 0, thumb = 0, star = false, group = "home", id = "m" + ++n, doc = true }) {
  const at = Timestamp.fromMillis(now - days * DAY);
  if (doc) await db.doc(`groups/${group}/messages/${id}`).set({
    from: "anna", name: "Anna", type: kb ? "image" : "text", text: kb ? "" : "hello", ts: at, updatedAt: at, deleted: false,
    starred: star, starredBy: star ? ["ben"] : [], hasMedia: !!kb, ...(kb && { media: { url: "http://x/" + id, thumb: "", name: "a.jpg" } }),
  });
  const base = clean.folder(group, "anna", id);
  if (kb) await bucket.file(base + "file.jpg").save(Buffer.alloc(kb * KB), { resumable: false });
  if (thumb) await bucket.file(base + "thumb.jpg").save(Buffer.alloc(thumb * KB), { resumable: false });
  return id;
}
const get = async (id, group = "home") => (await db.doc(`groups/${group}/messages/${id}`).get()).data();
const files = async (id, group = "home") => (await bucket.getFiles({ prefix: clean.folder(group, "anna", id) }))[0].length;
const stored = async () => (await bucket.getFiles())[0].reduce((a, f) => a + Number(f.metadata.size), 0);
const usage = async () => (await clean.usage(db).get()).data();

test.beforeEach(async () => {
  await fetch("http://127.0.0.1:8086/emulator/v1/projects/demo-cleanup/databases/(default)/documents", { method: "DELETE" });
  await Promise.all((await bucket.getFiles())[0].map((f) => f.delete()));
  await clean.setUp(db);
});

test("the real limits: 30 days, 4.8 GB, down to 4.5 GB, inside the free 5 GB", () => {
  assert.deepEqual(clean.LIMITS, { keepDays: 30, max: 4.8e9, target: 4.5e9 });
});

test("after 30 days unstarred messages and their files go; starred and younger ones stay", async () => {
  const oldText = await message({ days: 31 }), oldPhoto = await message({ days: 31, kb: 10, thumb: 2, group: "kunal" });
  const starText = await message({ days: 90, star: true }), starPhoto = await message({ days: 90, kb: 10, thumb: 2, star: true });
  const young = await message({ days: 29.9, kb: 10 });
  assert.equal(await clean.expire(db, bucket, now), 2);
  assert.equal(await get(oldText), undefined);
  assert.equal(await get(oldPhoto, "kunal"), undefined);
  assert.equal(await files(oldPhoto, "kunal"), 0);
  assert.ok(await get(starText)); assert.ok(await get(starPhoto)); assert.equal(await files(starPhoto), 2);
  assert.ok(await get(young)); assert.equal(await files(young), 1);
});

test("a deleted group goes with everything in it, also after stopping half-way; nothing else does", async () => {
  await db.doc("groups/trip").set({ name: "Trip", order: 9, deleted: false, photo: "p" }); await db.doc("groups/trip2").set({ name: "Trip 2", order: 10, deleted: false });
  await db.doc("members/a").set({ groups: ["trip", "home"] }); await db.doc("members/b").set({ groups: ["trip2"] });
  await db.doc("private/a").set({ muted: ["trip", "home"], reads: { trip: 1, home: 2 } });
  const inTrip = [await message({ group: "trip", kb: 10, thumb: 2 }), await message({ group: "trip", kb: 10, star: true })]; await Promise.all(Array.from({ length: 120 }, () => message({ group: "trip" })));
  const next = await message({ group: "trip2", kb: 10 }), home = await message({ kb: 10 }); await clean.recount(db, bucket);
  await assert.rejects(clean.purgeGroup(db, bucket, "trip")); await assert.rejects(clean.purgeGroup(db, bucket, "")); await clean.deletedGroups(db, bucket); assert.ok(await get(inTrip[0], "trip"));
  await db.doc("groups/trip").update({ deleted: true });
  await clean.deletedGroups(db, bucket);
  assert.equal((await db.collection("groups/trip/messages").get()).size, 0); for (const m of inTrip) assert.equal(await files(m, "trip"), 0);
  assert.deepEqual((await db.doc("members/a").get()).data().groups, ["home"]); assert.deepEqual((await db.doc("private/a").get()).data(), { muted: ["home"], reads: { home: 2 } });
  assert.deepEqual((await db.doc("members/b").get()).data().groups, ["trip2"]); assert.ok(await get(next, "trip2")); assert.equal(await files(next, "trip2"), 1); assert.ok(await get(home)); assert.equal(await files(home), 1);
  assert.equal((await usage()).bytes, 20 * KB); assert.equal((await db.doc("groups/trip").get()).get("purged"), true);
});

test("more old messages than one page are all removed", async () => {
  await Promise.all(Array.from({ length: 230 }, () => message({ days: 40 })));
  await message({ days: 1 });
  assert.equal(await clean.expire(db, bucket, now), 230);
  assert.equal((await db.collection("groups/home/messages").get()).size, 1);
});

test("above the limit the oldest unstarred files go and starred ones stay, across groups", async () => {
  const starred = await message({ days: 29, kb: 1000, star: true });
  const a = await message({ days: 20, kb: 400, thumb: 100, group: "kunal" }), b = await message({ days: 10, kb: 1000 });
  const c = await message({ days: 5, kb: 1000 }), d = await message({ days: 1, kb: 1400 });
  assert.equal(await stored(), 4900 * KB); // thumbnail included: without it, this would be exactly at the limit
  await clean.trim(db, bucket, small);
  assert.equal(await files(starred), 1);
  assert.equal(await files(a, "kunal"), 0);
  assert.deepEqual([await files(b), await files(c), await files(d)], [1, 1, 1]);
  assert.equal(await stored(), 4400 * KB);
  const gone = await get(a, "kunal");
  assert.equal(gone.mediaGone, true); assert.equal(gone.hasMedia, false); assert.equal(gone.media.url, "");
  assert.ok(gone.updatedAt.toMillis() > now - DAY, "devices must hear about it");
  assert.equal((await usage()).bytes, 4400 * KB);
});

test("at or below the limit nothing is removed", async () => {
  const a = await message({ days: 20, kb: 2400 }), b = await message({ days: 10, kb: 2400 });
  await clean.trim(db, bucket, small);
  assert.deepEqual([await files(a), await files(b)], [1, 1]);
});

test("a counter that drifted never deletes anything by itself", async () => {
  const a = await message({ days: 20, kb: 100 });
  await clean.usage(db).set({ bytes: 9e9 });
  await clean.trim(db, bucket, small);
  assert.equal(await files(a), 1);
  assert.equal((await usage()).bytes, 100 * KB);
});

test("unstarred files aren't enough: the oldest starred ones go too, newer starred ones and the messages stay", async () => {
  const a = await message({ days: 50, kb: 1500, star: true }), b = await message({ days: 20, kb: 1500, star: true });
  const c = await message({ days: 2, kb: 1700, star: true, group: "kunal" }), plain = await message({ days: 1, kb: 200 });
  await clean.trim(db, bucket, small);
  assert.deepEqual([await files(plain), await files(a), await files(b), await files(c, "kunal")], [0, 0, 1, 1]);
  assert.equal((await get(a)).mediaGone, true); assert.equal((await get(a)).starred, true);
  assert.equal((await usage()).bytes, 3200 * KB);
});

test("a message starred while the clean-up runs is kept", async () => {
  const a = await message({ days: 31, kb: 10 }), b = await message({ days: 20, kb: 2500 }), c = await message({ days: 10, kb: 2500 });
  // Someone stars the first two between reading and deleting.
  const late = new Proxy(db, { get: (t, k) => k !== "collectionGroup" ? (typeof t[k] === "function" ? t[k].bind(t) : t[k]) : (...x) => wrap(t.collectionGroup(...x)) });
  const wrap = (q) => new Proxy(q, { get: (t, k) => k === "get" ? async () => {
    const r = await t.get();
    for (const d of r.docs) if (!d.get("starred") && d.id !== c) await d.ref.update({ starred: true, starredBy: ["ben"] });
    return r;
  } : ["where", "orderBy", "limit", "startAfter"].includes(k) ? (...x) => wrap(t[k](...x)) : t[k] });
  await clean.expire(late, bucket, now);
  await clean.trim(late, bucket, small);
  assert.ok(await get(a)); assert.ok(await get(b));
  assert.deepEqual([await files(a), await files(b), await files(c)], [1, 1, 0]);
});

test("files whose message never arrived are removed after a day, others stay", async () => {
  const lost = await message({ kb: 10, doc: false }), fine = await message({ kb: 10 });
  const list = (await bucket.getFiles())[0];
  assert.equal(await clean.orphans(db, bucket, list, now), 0); // may still be on its way
  assert.equal(await clean.orphans(db, bucket, list, now + 1.5 * DAY), 1);
  assert.deepEqual([await files(lost), await files(fine)], [0, 1]);
});

test("soft delete and versioning are turned off", async () => {
  let saved;
  const fake = (m) => ({ getMetadata: async () => [m], setMetadata: async (x) => { saved = x; } });
  await clean.fixBucket(fake({ softDeletePolicy: { retentionDurationSeconds: "604800" } }));
  assert.equal(saved.softDeletePolicy.retentionDurationSeconds, 0); assert.equal(saved.versioning.enabled, false);
  saved = undefined;
  await clean.fixBucket(fake({ softDeletePolicy: { retentionDurationSeconds: "0" }, cors: [{}] }));
  assert.equal(saved, undefined);
});

test("the whole job", async () => {
  const old = await message({ days: 31, kb: 1000 }), oldest = await message({ days: 25, kb: 2000 }), star = await message({ days: 60, kb: 1500, star: true }), fresh = await message({ days: 1, kb: 1500 });
  await clean.cleanUp(db, bucket, now, small);
  assert.equal(await get(old), undefined);
  assert.deepEqual([await files(oldest), await files(star), await files(fresh)], [0, 1, 1]);
  assert.equal((await usage()).bytes, await stored());
});

test("calls are gone after a day", async () => {
  await Promise.all([["old", 2], ["new", 0.5]].map(([id, days]) => db.doc("calls/" + id).set({ ts: Timestamp.fromMillis(now - days * DAY) })));
  await clean.cleanUp(db, bucket, now, small);
  assert.deepEqual((await db.collection("calls").get()).docs.map((d) => d.id), ["new"]);
});
