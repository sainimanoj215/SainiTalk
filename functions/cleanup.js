/**
 * Keeps the app inside the free 5 GB of Cloud Storage and removes messages after 30 days.
 * Starred messages stay after 30 days. Their files go only if removing every unstarred file isn't enough, oldest first.
 *
 * system/storage: { bytes, checkedAt }
 *   bytes  what is in the bucket, thumbnails included. Uploads add to it and every removal here subtracts. It can
 *          drift (events may arrive twice), so files are only ever deleted after counting the bucket itself again.
 */
const { FieldValue, Timestamp } = require("firebase-admin/firestore");

const GB = 1e9, HOUR = 3600e3, DAY = 24 * HOUR;
const LIMITS = {
  keepDays: 30,
  /** Above this, the oldest files go, unstarred ones first... */
  max: 4.8 * GB,
  /** ...until this much is left, so it doesn't run for every single upload. */
  target: 4.5 * GB,
};
/** storage.rules refuses uploads that would pass 4.9 GB in total. */

const usage = (db) => db.doc("system/storage");
const folder = (group, from, id) => `media/${group}/${from}/${id}/`;
const size = (file) => Number(file.metadata.size || 0);
const conflict = (e) => e.code === 9 || e.code === 5; // changed, or already gone, since it was read

/** Deletes a message's files and subtracts what was really removed. */
async function removeFiles(db, bucket, prefix) {
  const [files] = await bucket.getFiles({ prefix });
  return removeList(db, files);
}
async function removeList(db, files) {
  let freed = 0;
  await Promise.all(files.map(async (f) => {
    try { await f.delete(); freed += size(f); } catch (e) { if (e.code !== 404) throw e; } // another run was faster
  }));
  if (freed) await usage(db).set({ bytes: FieldValue.increment(-freed) }, { merge: true });
  return freed;
}

/** Counts the bucket and saves the result: the true number. */
async function recount(db, bucket) {
  const [files] = await bucket.getFiles();
  let bytes = files.reduce((n, f) => n + size(f), 0);
  // Deleted files that the bucket still keeps for some days take up space too (see fixBucket).
  try {
    const [m] = await bucket.getMetadata();
    if (Number(m.softDeletePolicy?.retentionDurationSeconds || 0) > 0) {
      const [gone] = await bucket.getFiles({ softDeleted: true });
      bytes += gone.reduce((n, f) => n + size(f), 0);
    }
  } catch (e) { console.warn("soft-deleted files not counted", e.message); }
  await usage(db).set({ bytes, checkedAt: FieldValue.serverTimestamp() }, { merge: true });
  return { bytes, files };
}

/**
 * Over the limit: removes the oldest unstarred files until [target] is left, and only when none are left, the oldest
 * starred ones. The messages stay, marked `mediaGone`.
 */
async function trim(db, bucket, limits = LIMITS) {
  let { bytes } = await recount(db, bucket);
  if (bytes <= limits.max) return bytes;
  for (const starred of [false, true]) {
    const oldest = db.collectionGroup("messages").where("hasMedia", "==", true).where("starred", "==", starred).orderBy("ts").limit(50);
    let after;
    while (bytes > limits.target) {
      const { docs } = await (after ? oldest.startAfter(after) : oldest).get();
      if (!docs.length) break;
      after = docs[docs.length - 1];
      for (const d of docs) {
        if (bytes <= limits.target) break;
        try {
          // Only if nobody starred it (or changed it) since it was read.
          await d.ref.update(
            { hasMedia: false, mediaGone: true, "media.url": "", "media.thumb": "", updatedAt: FieldValue.serverTimestamp() },
            { lastUpdateTime: d.updateTime });
        } catch (e) { if (conflict(e)) continue; throw e; }
        bytes -= await removeFiles(db, bucket, folder(d.ref.parent.parent.id, d.get("from"), d.id));
      }
    }
  }
  return bytes;
}

/** Removes unstarred messages older than 30 days, with their files. Devices keep their own copy of the text. */
async function expire(db, bucket, now = Date.now(), limits = LIMITS) {
  const old = db.collectionGroup("messages").where("starred", "==", false)
    .where("ts", "<", Timestamp.fromMillis(now - limits.keepDays * DAY)).orderBy("ts").limit(100);
  let after, count = 0;
  for (;;) {
    const { docs } = await (after ? old.startAfter(after) : old).get();
    if (!docs.length) return count;
    after = docs[docs.length - 1];
    await Promise.all(docs.map(async (d) => {
      try { await d.ref.delete({ lastUpdateTime: d.updateTime }); } catch (e) { if (conflict(e)) return; throw e; }
      count++;
      if (d.get("type") !== "text") await removeFiles(db, bucket, folder(d.ref.parent.parent.id, d.get("from"), d.id));
    }));
  }
}

/**
 * Files whose message was never sent or is gone (the app closed half-way, or a clean-up stopped early).
 * To save reads, a file is looked up when it is one day old, and again once it is past the 30 days.
 */
async function orphans(db, bucket, files, now = Date.now(), limits = LIMITS) {
  const byMessage = new Map();
  for (const f of files) {
    const age = now - Date.parse(f.metadata.timeCreated), [top, group, , id] = f.name.split("/");
    if (top !== "media" || !id) continue;
    if ((age > DAY && age < 2 * DAY) || age > (limits.keepDays + 1) * DAY) {
      const path = `groups/${group}/messages/${id}`;
      byMessage.set(path, [...(byMessage.get(path) || []), f]);
    }
  }
  const paths = [...byMessage.keys()], lost = [];
  for (let i = 0; i < paths.length; i += 100) {
    const docs = await db.getAll(...paths.slice(i, i + 100).map((p) => db.doc(p)), { fieldMask: ["hasMedia"] });
    docs.forEach((d) => { if (!d.exists || !d.get("hasMedia")) lost.push(...byMessage.get(d.ref.path)); });
  }
  for (let i = 0; i < lost.length; i += 50) await removeList(db, lost.slice(i, i + 50));
  return lost.length;
}

/**
 * New buckets keep deleted files for 7 more days, and those count as stored: turn that and versioning off.
 * CORS lets the service worker see whether a photo really arrived before keeping it (links are secret either way).
 */
async function fixBucket(bucket) {
  const [m] = await bucket.getMetadata();
  if (Number(m.softDeletePolicy?.retentionDurationSeconds || 0) === 0 && !m.versioning?.enabled && m.cors?.length) return;
  await bucket.setMetadata({
    softDeletePolicy: { retentionDurationSeconds: 0 }, versioning: { enabled: false },
    cors: [{ origin: ["*"], method: ["GET"], responseHeader: ["Content-Type"], maxAgeSeconds: 86400 }],
  });
  console.log("Bucket: soft delete and versioning are now off");
}

/** Calls hold the phones' network addresses: gone after a day. */
async function oldCalls(db, now = Date.now()) {
  const { docs } = await db.collection("calls").where("ts", "<", Timestamp.fromMillis(now - DAY)).limit(300).get();
  await Promise.all(docs.map((d) => d.ref.delete()));
  return docs.length;
}

/**
 * Clears away a group an admin deleted: first nobody is in it any more, then its files and messages go, starred ones too.
 * Its document stays, marked, so a run that stopped half-way is finished by the next clean-up.
 */
async function purgeGroup(db, bucket, group) {
  const ref = db.doc("groups/" + group);
  if (!group || (await ref.get()).get("deleted") !== true) throw new Error("Not a deleted group");
  const { docs } = await db.collection("members").where("groups", "array-contains", group).get();
  await Promise.all(docs.map(async (d) => {
    await d.ref.update({ groups: FieldValue.arrayRemove(group) });
    await db.doc("private/" + d.id).update({ muted: FieldValue.arrayRemove(group), [`reads.${group}`]: FieldValue.delete() }).catch((e) => { if (e.code !== 5) throw e; });
  }));
  const [files] = await bucket.getFiles({ prefix: `media/${group}/` });
  for (let i = 0; i < files.length; i += 50) await removeList(db, files.slice(i, i + 50));
  await db.recursiveDelete(ref.collection("messages"));
  await ref.update({ purged: true, photo: FieldValue.delete() });
}
async function deletedGroups(db, bucket) {
  const { docs } = await db.collection("groups").where("deleted", "==", true).get();
  for (const d of docs) if (!d.get("purged")) await purgeGroup(db, bucket, d.id);
}

/** The whole scheduled job. One step failing doesn't stop the others. */
async function cleanUp(db, bucket, now = Date.now(), limits = LIMITS) {
  const errors = [];
  const step = async (name, f) => {
    try { return await f(); } catch (e) { console.error(`Clean-up: ${name} failed`, e); errors.push(name); }
  };
  await step("bucket settings", () => fixBucket(bucket));
  await step("deleted groups", () => deletedGroups(db, bucket));
  const messages = await step("old messages", () => expire(db, bucket, now, limits));
  const lost = await step("files without a message", async () => orphans(db, bucket, (await bucket.getFiles())[0], now, limits));
  await step("old calls", () => oldCalls(db, now));
  const bytes = await step("storage limit", () => trim(db, bucket, limits));
  console.log(`Clean-up: ${messages} old message(s), ${lost} lost file(s), ${bytes} bytes stored`);
  if (errors.length) throw new Error("Clean-up incomplete: " + errors.join(", "));
}

/** system/storage must exist before the first upload: the storage rules read it. */
async function setUp(db) {
  await usage(db).create({ bytes: 0 }).catch((e) => { if (e.code !== 6) throw e; });
}

module.exports = { LIMITS, usage, folder, removeFiles, recount, trim, expire, orphans, oldCalls, purgeGroup, deletedGroups, fixBucket, cleanUp, setUp };
