// People chatting in Chrome, on the LOCAL emulators and `npm run dev`. Scenarios use different groups and people, so
// they run at the same time. Screenshots of failures: SHOTS=folder node --test dev/chat.test.mjs
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { auth, bucket, db, message, PASSWORD, person, quota, Timestamp, wipe } from "./seed.mjs";

const URL_ = process.env.URL ?? "http://localhost:5190/", run = "c" + Date.now().toString(36);
let browser;
const until = async (f, what, ms = 15000) => {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 150))) { if (await f()) return; if (Date.now() > end) throw new Error("waited too long: " + what); }
};
async function open(id, size = { width: 390, height: 844 }) {
  const ctx = await browser.newContext({ viewport: size, permissions: ["microphone", "clipboard-write"], hasTouch: false });
  const p = await ctx.newPage();
  p.setDefaultTimeout(15000);
  p.errors = [];
  p.on("pageerror", (e) => p.errors.push(e.message));
  await p.goto(URL_);
  if (id) {
    await p.getByLabel("E-mail").fill(id + "@example.com"); await p.getByLabel("Password").fill(PASSWORD);
    await p.getByRole("button", { name: "Sign in" }).click();
    await p.getByRole("button", { name: "Settings" }).waitFor();
  }
  return p;
}
const enter = (p, name) => p.locator(".list .row", { hasText: name }).click();
const say = async (p, text) => { await p.getByLabel("Message", { exact: true }).fill(text); await p.getByRole("button", { name: "Send", exact: true }).click(); };
const bubble = (p, text) => p.locator(".bubble", { hasText: text });
const menu = async (p, text, item) => { await bubble(p, text).last().click({ button: "right" }); await p.getByRole("menuitem", { name: item }).click(); };
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAICAYAAADA+m62AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC", "base64");
const filesOf = async (group, who) => (await bucket.getFiles({ prefix: `media/${group}/${who}/` }))[0].length;
before(async () => {
  await wipe();
  await Promise.all([
    person(run + "boss", "Boss", { role: "admin" }), person(run + "ann", "Ann"), person(run + "bob", "Bob"), person(run + "mia", "Mia"), person(run + "max", "Max"),
    person(run + "gboss", "Gboss", { role: "admin" }), person(run + "gmia", "Gmia"), person(run + "gmax", "Gmax"),
    person(run + "pam", "Pam"), person(run + "old", "Old"), person(run + "few", "Few", { groups: ["home", "samrat"] }),
  ]);
  await db.doc("system/pictures").set({ home: "data:image/jpeg;base64,/9j/AAAA" }); // set before groups had documents
  browser = await chromium.launch({ executablePath: new URL("chrome.sh", import.meta.url).pathname, args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
});
after(async () => { await browser.close(); process.exit(process.exitCode ?? 0); });

test("chat", { concurrency: 3 }, async (t) => {
  const go = (name, f) => t.test(name, { timeout: 80000 }, async () => {
    const pages = [];
    try { await f(async (...a) => { const p = await open(...a); pages.push(p); return p; }); for (const p of pages) assert.deepEqual(p.errors, []); }
    catch (e) { if (process.env.SHOTS) for (const [i, p] of pages.entries()) await p.screenshot({ path: `${process.env.SHOTS}/${name.slice(0, 14).replace(/\W/g, "_")}-${i}.png` }).catch(() => {}); throw e; }
    finally { for (const p of pages) await p.context().close(); }
  });

  await Promise.all([
    go("text: names, unread badge, emoji, reply, star, delete", async (open) => {
      const [a, b] = await Promise.all([open(run + "ann"), open(run + "bob", { width: 1280, height: 800 })]);
      assert.deepEqual(await a.locator(".list .row b").allTextContents(), ["Kiyansh", "Kunal", "Samrat", "Gurvikaa", "Home"]);
      await enter(b, "Kunal");
      await say(b, "Hello family"); await say(b, "Second line");
      const row = a.locator(".list .row", { hasText: "Kunal" });
      await row.locator(".badge", { hasText: "2" }).waitFor();
      await row.getByText("Bob: Second line").waitFor();
      await row.click();
      await bubble(a, "Hello family").getByText("Bob").waitFor();
      await a.locator(".unread-line", { hasText: "2 unread messages" }).waitFor();
      await a.locator(".chip", { hasText: "Today" }).waitFor();
      await a.getByRole("button", { name: "Emoji" }).click(); await a.getByRole("button", { name: "😂" }).first().click();
      await a.getByRole("button", { name: "Send", exact: true }).click();
      await b.locator(".text-big", { hasText: "😂" }).waitFor();
      await menu(a, "Hello family", "Reply"); await say(a, "Hi Bob");
      await bubble(b, "Hi Bob").locator(".quote", { hasText: "Hello family" }).waitFor();
      await menu(a, "Hello family", "Star"); await bubble(b, "Hello family").last().getByLabel("Starred").waitFor();
      const doc = (await db.collection("groups/kunal/messages").where("text", "==", "Hello family").where("from", "==", run + "bob").get()).docs[0];
      assert.equal(doc.get("starred"), true);
      await menu(b, "Second line", "Delete"); await b.getByRole("button", { name: "Delete", exact: true }).click();
      await a.getByText("This message was deleted").waitFor();
      await a.getByRole("button", { name: "Back" }).click();
      await until(async () => !(await row.locator(".badge").count()), "badge gone");
      await until(async () => (await db.doc(`private/${run}ann`).get()).get("reads.kunal") > 0, "read mark saved");
      await a.getByRole("button", { name: "Starred messages" }).click(); await a.locator(".row", { hasText: "Hello family" }).click();
      await a.locator(".flash", { hasText: "Hello family" }).waitFor();
    }),

    go("photos, videos, voice notes and files; deleting one frees its space", async (open) => {
      const [m, x] = await Promise.all([open(run + "mia"), open(run + "max")]);
      await Promise.all([enter(m, "Samrat"), enter(x, "Samrat")]);
      const video = Buffer.from(await m.evaluate(async () => {
        const c = document.createElement("canvas"); c.width = 64; c.height = 48; const g = c.getContext("2d"); let n = 0;
        const t = setInterval(() => { g.fillStyle = `hsl(${n++ * 20} 80% 50%)`; g.fillRect(0, 0, 64, 48); }, 30);
        const r = new MediaRecorder(c.captureStream(30), { mimeType: "video/webm" }), parts = []; r.ondataavailable = (e) => parts.push(e.data);
        r.start(); await new Promise((o) => setTimeout(o, 700)); await new Promise((o) => { r.onstop = o; r.stop(); }); clearInterval(t);
        return [...new Uint8Array(await new Blob(parts).arrayBuffer())];
      }));
      await m.locator("input[type=file]").setInputFiles([{ name: "a.png", mimeType: "image/png", buffer: png }, { name: "v.webm", mimeType: "video/webm", buffer: video }, { name: "bill.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") }]);
      await x.getByRole("button", { name: "Open photo" }).waitFor(); await x.getByRole("button", { name: "Play video" }).waitFor(); await x.locator(".file", { hasText: "bill.pdf" }).waitFor();
      await until(() => x.locator(".thumb img").evaluateAll((l) => l.length === 2 && l.every((i) => i.naturalWidth > 0)), "pictures shown");
      await m.getByRole("button", { name: "Record voice message" }).click(); await m.waitForTimeout(1500); await m.getByRole("button", { name: "Send voice message" }).click();
      await x.locator(".voice").getByRole("button", { name: "Play" }).click(); await x.locator(".voice").getByRole("button", { name: "Pause" }).waitFor();
      await until(async () => (await filesOf("samrat", run + "mia")) === 5, "5 files with the video's picture");
      const before = (await db.doc("system/storage").get()).get("bytes");
      assert.ok(before > 0, "uploads are counted");
      await x.getByRole("button", { name: "Open photo" }).click(); await x.getByRole("dialog").waitFor(); await x.keyboard.press("Escape");
      await m.getByRole("button", { name: "Play video" }).click({ button: "right" }); await m.getByRole("menuitem", { name: "Delete" }).click(); await m.getByRole("button", { name: "Delete", exact: true }).click();
      await until(async () => (await filesOf("samrat", run + "mia")) === 3, "video and its picture removed");
      await until(async () => !(await x.getByRole("button", { name: "Play video" }).count()), "video gone for the other");
      // The clean-up took the photo to make room.
      const photo = (await db.collection("groups/samrat/messages").where("from", "==", run + "mia").where("type", "==", "image").get()).docs[0];
      await photo.ref.update({ hasMedia: false, mediaGone: true, "media.url": "", updatedAt: Timestamp.now() });
      await x.getByText("This photo is no longer stored").waitFor();
    }),

    go("history: paging, kept on the device, not downloaded twice", async (open) => {
      await Promise.all(Array.from({ length: 130 }, (_, i) => message("gurvikaa", `${run}${i}`, "x", "Xi", `History ${i} end`, 200 + (130 - i) * 10)));
      const p = await open(run + "pam");
      await enter(p, "Gurvikaa"); await bubble(p, "History 129 end").waitFor();
      assert.equal(await bubble(p, "History 0 end").count(), 0);
      await until(async () => { await p.locator(".messages").evaluate((e) => { e.scrollTop = -e.scrollHeight; }); return bubble(p, "History 0 end").count(); }, "the oldest message");
      // Changed or removed behind the app's back, without `updatedAt`: only a second download would notice.
      await db.doc(`groups/gurvikaa/messages/${run}128`).update({ text: "DOWNLOADED AGAIN" });
      await db.doc(`groups/gurvikaa/messages/${run}10`).delete();
      await p.reload(); await bubble(p, "History 128 end").waitFor(); await p.waitForTimeout(1500);
      assert.equal(await p.getByText("DOWNLOADED AGAIN").count(), 0);
      await until(async () => { await p.locator(".messages").evaluate((e) => { e.scrollTop = -e.scrollHeight; }); return bubble(p, "History 10 end").count(); }, "the removed message is still on this device");
      await message("gurvikaa", run + "new", "x", "Xi", "Brand new", 0); await bubble(p, "Brand new").waitFor({ state: "attached" });
    }),

    go("offline: messages and photos wait and are sent later", async (open) => {
      const p = await open(run + "old");
      await enter(p, "Kiyansh"); await p.waitForTimeout(500);
      await p.context().setOffline(true);
      await say(p, "Written offline"); await p.locator("input[type=file]").setInputFiles({ name: "a.png", mimeType: "image/png", buffer: png });
      await bubble(p, "Written offline").getByLabel("Sending").waitFor();
      await p.locator(".progress").waitFor();
      const sent = () => db.collection("groups/kiyansh/messages").where("from", "==", run + "old").get();
      assert.equal((await sent()).size, 0);
      await p.context().setOffline(false);
      await until(async () => (await sent()).size === 2, "both sent", 25000);
      await until(async () => !(await p.getByLabel("Sending").count()), "clock gone");
    }),

    go("joining: a new person waits, the admin approves, access can be taken away", async (open) => {
      const id = run + "new", [boss, p] = await Promise.all([open(run + "boss"), open()]);
      await p.getByRole("button", { name: "Create an account" }).click();
      await p.getByLabel("Your name").fill("Newcomer " + run); await p.getByLabel("E-mail").fill(id + "@example.com"); await p.getByLabel("Password").fill(PASSWORD);
      await p.getByRole("button", { name: "Create account" }).click(); await p.getByText("Almost there").waitFor();
      await boss.getByRole("button", { name: "Settings" }).click(); await boss.getByRole("button", { name: "Members" }).click();
      const line = boss.locator(".person", { hasText: "Newcomer " + run });
      await line.getByText(id + "@example.com").waitFor(); await line.getByRole("button", { name: "Approve" }).click();
      await p.locator(".list .row", { hasText: "Home" }).waitFor(); assert.equal(await p.locator(".list .row").count(), 5);
      await line.getByRole("button", { name: "Kunal" }).click(); await until(async () => (await p.locator(".list .row").count()) === 4, "Kunal taken away");
      await line.getByRole("button", { name: "Remove", exact: true }).click(); await boss.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
      await p.getByText("No access").waitFor();
      await until(() => p.evaluate(() => new Promise((ok) => { const r = indexedDB.open("saini-talk"); r.onsuccess = () => { const c = r.result.transaction("messages").objectStore("messages").count(); c.onsuccess = () => { ok(c.result === 0); r.result.close(); }; }; })), "messages wiped from the device");
      await auth.getUserByEmail(id + "@example.com");
    }),

    go("an admin creates, renames and deletes a group; the others follow at once", async (open) => {
      const [boss, mia, max] = await Promise.all([open(run + "gboss"), open(run + "gmia"), open(run + "gmax", { width: 320, height: 600 })]), row = (p, n) => p.locator(".list .row", { hasText: n }), shot = async (p, n) => { if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/${n}.png` }); };
      assert.equal(await mia.getByRole("button", { name: "New group" }).count(), 0);
      await row(boss, "Home").waitFor(); await until(async () => (await db.collection("groups").where("deleted", "==", false).get()).size >= 5, "first five written down"); assert.equal((await db.doc("groups/home").get()).get("photo"), "data:image/jpeg;base64,/9j/AAAA");
      await boss.getByRole("button", { name: "New group" }).click(); const create = boss.getByRole("button", { name: "Create group" }); assert.ok(await create.isDisabled());
      await boss.getByLabel("Group name").fill("home"); await boss.getByText("already a group").waitFor(); assert.ok(await create.isDisabled());
      await boss.getByLabel("Group name").fill("Cousins " + run); await boss.getByRole("checkbox", { name: "Gmia" }).check(); await shot(boss, "g-new"); await create.click();
      await say(boss, "Welcome cousins"); await row(mia, "Cousins " + run).getByText("Welcome cousins").waitFor(); assert.equal(await row(max, "Cousins").count(), 0);
      const id = (await db.collection("groups").where("name", "==", "Cousins " + run).get()).docs[0].id;
      await enter(mia, "Cousins " + run); await say(mia, "Hello!"); await bubble(boss, "Hello!").waitFor(); await mia.locator("input[type=file]").first().setInputFiles({ name: "a.png", mimeType: "image/png", buffer: png }); await until(async () => (await filesOf(id, run + "gmia")) > 0, "photo sent");
      await boss.getByRole("button", { name: /group info/ }).click(); await boss.getByRole("button", { name: "Rename group" }).click(); await boss.getByLabel("Group name").fill("Trip " + run); await boss.getByRole("button", { name: "Save" }).click();
      await mia.getByRole("button", { name: `Trip ${run}, group info` }).click(); await mia.locator(".info .row", { hasText: "Gmia" }).waitFor(); assert.equal(await mia.getByRole("button", { name: /Rename|Delete group/ }).count(), 0); await shot(boss, "g-info");
      await boss.getByRole("button", { name: "Delete group" }).click(); const sure = boss.getByRole("button", { name: "Delete for everyone" }); assert.ok(await sure.isDisabled()); await boss.getByLabel("Group name").fill("trip " + run); await shot(boss, "g-delete"); await sure.click();
      for (const p of [boss, mia]) { await row(p, "Home").waitFor(); await until(async () => (await row(p, "Trip").count()) === 0, "gone from the list"); assert.equal(await row(p, "").count(), 5); }
      await until(async () => (await db.doc("groups/" + id).get()).get("purged") === true, "cleared on the server"); assert.equal(await filesOf(id, run + "gmia"), 0); assert.equal((await db.collection(`groups/${id}/messages`).get()).size, 0);
      await until(() => mia.evaluate((g) => new Promise((ok) => { const r = indexedDB.open("saini-talk"); r.onsuccess = () => { const c = r.result.transaction("messages").objectStore("messages").count(IDBKeyRange.bound([g], [g, []])); c.onsuccess = () => { ok(c.result === 0); r.result.close(); }; }; }), id), "gone from the device");
      await mia.reload(); await row(mia, "Home").waitFor(); assert.equal(await row(mia, "").count(), 5);
    }),

    go("an admin whose groups were mistyped in the console joins them in the app", async (open) => {
      const id = run + "chief"; await person(id, "Chief", { role: "admin" }); await db.doc("members/" + id).update({ groups: ["Home "] });
      const p = await open(id);
      await p.getByRole("button", { name: "Join all groups" }).click(); await p.locator(".list .row").nth(4).waitFor();
      await p.getByRole("button", { name: "Settings" }).click(); await p.getByRole("button", { name: "Members" }).click();
      const line = p.locator(".person", { hasText: "Chief (you)" }); await line.getByRole("button", { name: "Kunal" }).click();
      await until(async () => (await db.doc("members/" + id).get()).get("groups").join() === "kiyansh,samrat,gurvikaa,home", "own group left");
      assert.equal(await line.getByRole("button", { name: "Remove" }).count(), 0);
    }),

    go("someone in two groups sees two; signing out leaves nothing behind; nothing is cut off", async (open) => {
      const p = await open(run + "few", { width: 320, height: 600 });
      assert.deepEqual(await p.locator(".list .row b").allTextContents(), ["Samrat", "Home"]);
      const fits = () => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      assert.ok(await fits()); await enter(p, "Home"); assert.ok(await fits());
      await p.getByRole("button", { name: /group info/ }).click(); await p.locator(".info .row", { hasText: "Few" }).waitFor(); assert.ok(await fits());
      await p.goBack(); await p.goBack(); await p.getByRole("button", { name: "Settings" }).click(); assert.ok(await fits());
      await p.getByRole("button", { name: "Sign out" }).click(); await p.getByRole("dialog").getByRole("button", { name: "Sign out" }).click();
      await p.getByRole("button", { name: "Sign in" }).waitFor();
      await p.waitForLoadState();
      const left = () => p.evaluate(() => new Promise((ok) => { const r = indexedDB.open("saini-talk"); r.onsuccess = () => { const has = r.result.objectStoreNames.contains("messages"); if (!has) return r.result.close(), ok(0); const c = r.result.transaction("messages").objectStore("messages").count(); c.onsuccess = () => { r.result.close(); ok(c.result); }; }; })).catch(() => -1);
      await until(async () => (await left()) === 0, "messages gone from the device");
    }),
  ]);

  // By itself: the storage counter is shared by everyone.
  await go("storage full: the file is refused and can be sent again later", async (open) => {
    const m = await open(run + "mia");
    await enter(m, "Samrat"); await quota(4.9e9);
    await m.locator("input[type=file]").setInputFiles({ name: "late.pdf", mimeType: "application/pdf", buffer: Buffer.from("x") });
    await m.getByText("The shared storage may be full").waitFor(); await quota(0);
    await m.getByRole("button", { name: "Try again" }).click(); await m.locator("a.file[href]", { hasText: "late.pdf" }).waitFor();
  });
});
