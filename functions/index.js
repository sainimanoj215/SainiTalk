const { onDocumentCreated, onDocumentUpdated } = require("firebase-functions/v2/firestore");
const { onObjectFinalized } = require("firebase-functions/v2/storage");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { setGlobalOptions } = require("firebase-functions/v2");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { getMessaging } = require("firebase-admin/messaging");
const { getStorage } = require("firebase-admin/storage");
const clean = require("./cleanup");

// Next to the database and the files; few instances, to cap the cost.
setGlobalOptions({ region: "us-central1", maxInstances: 2, memory: "256MiB" });
initializeApp();
const db = getFirestore();
const bucket = () => getStorage().bucket();

const NAMES = { kiyansh: "Kiyansh", kunal: "Kunal", samrat: "Samrat", gurvikaa: "Gurvikaa", home: "Home" };

// ---------- Storage ----------
/** Each upload is added to the counter; over the limit, the oldest files go at once, unstarred ones first. */
exports.fileAdded = onObjectFinalized({ memory: "512MiB", maxInstances: 1, timeoutSeconds: 300 }, async (event) => {
  await clean.usage(db).set({ bytes: FieldValue.increment(Number(event.data.size)) }, { merge: true });
  const used = (await clean.usage(db).get()).data();
  if (used.bytes > clean.LIMITS.max) await clean.trim(db, bucket());
});

/** Four times a day. A single job, because Google gives only three free ones per billing account. */
exports.cleanUp = onSchedule({ schedule: "every 6 hours", memory: "512MiB", timeoutSeconds: 540, maxInstances: 1 }, () => clean.cleanUp(db, bucket()));

exports.messageChanged = onDocumentUpdated("groups/{group}/messages/{id}", async (event) => {
  const was = event.data.before.data(), now = event.data.after.data(), { group, id } = event.params;
  // Deleted by its sender: remove the files. (The app can't delete files itself.)
  if (now.deleted && !was.deleted && was.type !== "text") await clean.removeFiles(db, bucket(), clean.folder(group, now.from, id));
});

// ---------- Notifications ----------
/** People and their devices, remembered for a minute so a lively chat doesn't read them for every message. */
let people, peopleAt = 0;
async function everyone() {
  if (!people || Date.now() - peopleAt > 60_000) {
    const [members, priv] = await Promise.all([db.collection("members").where("status", "==", "approved").get(), db.collection("private").get()]);
    const devices = new Map(priv.docs.map((d) => [d.id, d.data()]));
    people = members.docs.map((d) => ({ uid: d.id, ...d.data(), ...{ tokens: [], muted: [] }, ...devices.get(d.id) }));
    peopleAt = Date.now();
  }
  return people;
}

const DEAD = ["messaging/registration-token-not-registered", "messaging/invalid-registration-token"];
/** Sends to all devices of [list] and forgets devices that are gone. */
async function push(list, data) {
  const to = list.flatMap((p) => p.tokens.map((token) => ({ uid: p.uid, token })));
  for (let i = 0; i < to.length; i += 500) {
    const part = to.slice(i, i + 500);
    const res = await getMessaging().sendEachForMulticast({ tokens: part.map((t) => t.token), data, webpush: { headers: { Urgency: "high", TTL: "86400" } } });
    await Promise.all(res.responses.map(async (r, n) => {
      if (r.success) return;
      if (!DEAD.includes(r.error?.code)) return console.error("push failed", r.error?.code);
      people = undefined;
      await db.doc(`private/${part[n].uid}`).update({ tokens: FieldValue.arrayRemove(part[n].token) });
    }));
  }
}

const preview = (m) => ({ image: "📷 Photo", video: "🎥 Video", voice: "🎤 Voice message", file: "📄 " + (m.media?.name || "File") })[m.type] || m.text;

exports.messageAdded = onDocumentCreated("groups/{group}/messages/{id}", async (event) => {
  const m = event.data?.data(), { group } = event.params;
  if (!m) return;
  const list = (await everyone()).filter((p) => p.uid !== m.from && p.groups.includes(group) && !p.muted.includes(group));
  await push(list, { type: "message", group, title: NAMES[group] || "Saini Talk", body: `${m.name}: ${preview(m)}`.slice(0, 300) });
});

exports.memberAdded = onDocumentCreated("members/{uid}", async (event) => {
  await clean.setUp(db);
  const admins = (await everyone()).filter((p) => p.role === "admin");
  await push(admins, { type: "join", title: "Saini Talk", body: `${event.data.get("name")} asks to join`.slice(0, 300) });
});
