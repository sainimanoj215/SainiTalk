const { onDocumentCreated, onDocumentUpdated } = require("firebase-functions/v2/firestore");
const { onObjectFinalized } = require("firebase-functions/v2/storage");
const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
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

/** Until an admin has opened the version that writes the groups down. */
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
/** An admin deleted a group: clear it away now. The clean-up finishes what this didn't manage. */
exports.groupChanged = onDocumentUpdated({ document: "groups/{group}", memory: "512MiB", timeoutSeconds: 540, maxInstances: 1 }, async (event) => {
  if (!event.data.after.get("deleted") || event.data.before.get("deleted")) return;
  await clean.purgeGroup(db, bucket(), event.params.group);
  people = undefined;
});

/** People and their devices, remembered for a minute so a lively chat doesn't read them for every message. */
let people, peopleAt = 0, names = {};
async function everyone() {
  if (!people || Date.now() - peopleAt > 60_000) {
    const [members, priv, groups] = await Promise.all([db.collection("members").where("status", "==", "approved").get(), db.collection("private").get(), db.collection("groups").get()]);
    names = { ...NAMES, ...Object.fromEntries(groups.docs.map((d) => [d.id, d.get("name")])) };
    const devices = new Map(priv.docs.map((d) => [d.id, d.data()]));
    people = members.docs.map((d) => ({ uid: d.id, ...d.data(), ...{ tokens: [], muted: [] }, ...devices.get(d.id) }));
    peopleAt = Date.now();
  }
  return people;
}

/** Nothing to change any more if it was deleted meanwhile. */
const gone = (e) => { if (e.code !== 5) throw e; };
/** The people of [group], and its name in `names`. A group made less than a minute ago isn't remembered yet. */
async function inGroup(group) {
  if (!names[group]) people = undefined;
  return (await everyone()).filter((p) => p.groups.includes(group));
}
const DEAD = ["messaging/registration-token-not-registered", "messaging/invalid-registration-token"];
/** Sends to all devices of [list] and forgets devices that are gone. */
async function push(list, data, ttl = 86400) {
  if (process.env.FUNCTIONS_EMULATOR) return; // tests never reach Google
  const to = list.flatMap((p) => p.tokens.map((token) => ({ uid: p.uid, token })));
  for (let i = 0; i < to.length; i += 500) {
    const part = to.slice(i, i + 500);
    const res = await getMessaging().sendEachForMulticast({ tokens: part.map((t) => t.token), data, android: { priority: "high", ttl: ttl * 1000 }, webpush: { headers: { Urgency: "high", TTL: String(ttl) } } });
    await Promise.all(res.responses.map(async (r, n) => {
      if (r.success) return;
      if (!DEAD.includes(r.error?.code)) return console.error("push failed", r.error?.code);
      people = undefined;
      await db.doc(`private/${part[n].uid}`).update({ tokens: FieldValue.arrayRemove(part[n].token) }).catch(gone);
    }));
  }
}

const preview = (m) => ({ image: "📷 Photo", video: "🎥 Video", voice: "🎤 Voice message", file: "📄 " + (m.media?.name || "File") })[m.type] || m.text;

exports.messageAdded = onDocumentCreated("groups/{group}/messages/{id}", async (event) => {
  const m = event.data?.data(), { group } = event.params;
  if (!m) return;
  const list = (await inGroup(group)).filter((p) => p.uid !== m.from && !p.muted.includes(group));
  await push(list, { type: "message", group, title: names[group] || "Saini Talk", body: `${m.name}: ${preview(m)}`.slice(0, 300) });
});

exports.memberAdded = onDocumentCreated("members/{uid}", async (event) => {
  await clean.setUp(db);
  const admins = (await everyone()).filter((p) => p.role === "admin");
  await push(admins, { type: "join", title: "Saini Talk", body: `${event.data.get("name")} asks to join`.slice(0, 300) });
});

// ---------- Calls ----------
const kind = (c) => (c.video ? "video call" : "voice call");
const called = async (c) => (await inGroup(c.group)).filter((p) => p.uid === c.to);

/** Rings the phone of the person called, muted group or not. Not worth delivering later than a minute. */
exports.callAdded = onDocumentCreated("calls/{id}", async (event) => {
  const c = event.data?.data();
  if (c?.siren) return push(await called(c), { type: "siren", call: event.params.id, group: c.group, title: "🚨 Siren", body: `${c.name} is sounding the siren for you · ${names[c.group]}` }, 60);
  if (c) await push(await called(c), { type: "call", call: event.params.id, group: c.group, title: c.name, body: `Incoming ${kind(c)} · ${names[c.group]}` }, 60);
});
exports.callChanged = onDocumentUpdated("calls/{id}", async (event) => {
  const was = event.data.before.data(), now = event.data.after.data();
  // The caller has seen it by now, or its phone is off: the call is over either way.
  if (["declined", "busy"].includes(now.state) && now.open.length) await event.data.after.ref.update({ open: [] }).catch(gone);
  if (was.state !== "ringing" || !["ended", "busy"].includes(now.state)) return;
  await push(await called(now), { type: "missed", call: event.params.id, group: now.group, title: now.name, body: `${now.siren ? "Sounded the siren for you" : `Missed ${kind(now)}`} · ${names[now.group]}` });
});

/**
 * From the Android app while it is closed: the siren sounds there ("on"), or is over or was stopped ("ended"). Nobody is signed in then:
 * the phone's own notification token, which only it and its owner's account know, shows whose phone it is.
 */
exports.sirenState = onRequest({ invoker: "public", cors: false }, async (req, res) => {
  const { id, token, state } = req.method === "POST" && req.body ? req.body : {};
  if (![id, token].every((x) => typeof x === "string" && x) || !/^[A-Za-z0-9]{10,40}$/.test(id) || token.length > 4096 || !["on", "ended"].includes(state)) return void res.status(400).end();
  const ref = db.doc(`calls/${id}`), c = (await ref.get()).data();
  const owner = c?.siren && (await db.doc(`private/${c.to}`).get());
  if (!owner?.get("tokens")?.includes(token)) return void res.status(403).end();
  await db.runTransaction(async (t) => {
    const now = (await t.get(ref)).data();
    if (state === "on" ? now?.state === "ringing" : now?.open.length) t.update(ref, state === "on" ? { state } : { state, open: [] });
  });
  res.status(204).end();
});

// Set by the owner with `firebase functions:secrets:set`; the same Cloudflare key as the owner's other app.
const TURN_ID = defineSecret("CF_TURN_KEY_ID"), TURN_TOKEN = defineSecret("CF_TURN_API_TOKEN");
/** Logins for Cloudflare's relay, valid a day, for calls between networks that can't reach each other directly. */
exports.callServers = onCall({ secrets: [TURN_ID, TURN_TOKEN] }, async (req) => {
  const who = req.auth && (await db.doc(`members/${req.auth.uid}`).get());
  if (who?.get("status") !== "approved") throw new HttpsError("permission-denied", "Members only");
  if (process.env.FUNCTIONS_EMULATOR) return { iceServers: [] };
  const res = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(TURN_ID.value().trim())}/credentials/generate-ice-servers`, {
    method: "POST", headers: { Authorization: `Bearer ${TURN_TOKEN.value().trim()}`, "Content-Type": "application/json" }, body: JSON.stringify({ ttl: 86400 }),
  });
  if (!res.ok) { console.error("Cloudflare relay refused", res.status); throw new HttpsError("unavailable", "No relay"); }
  // Browsers never use port 53 and wait for it in vain.
  const list = [(await res.json()).iceServers].flat().map((s) => ({ ...s, urls: [s.urls].flat().filter((u) => !/:53(\?|$)/.test(u)) }));
  return { iceServers: list.filter((s) => s.urls.length) };
});
