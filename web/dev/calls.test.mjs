// Calls and the camera in Chrome, with its made-up camera and microphone, on the LOCAL emulators and `npm run dev`.
// Real connections between the pages, but on one computer: the relay is only used between real phones.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { db, PASSWORD, person, wipe } from "./seed.mjs";

const URL_ = process.env.URL ?? "http://localhost:5190/", run = "v" + Date.now().toString(36);
let browser;
const until = async (f, what, ms = 15000) => { for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 150))) { if (await f()) return; if (Date.now() > end) throw new Error("waited too long: " + what); } };
async function open(id) {
  const p = await (await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ["microphone", "camera"] })).newPage();
  p.setDefaultTimeout(15000); p.errors = []; p.on("pageerror", (e) => p.errors.push(e.message));
  await p.addInitScript(() => { window.pcs = []; window.audios = []; const A = AudioContext; window.AudioContext = class extends A { constructor() { super(); window.audios.push(this); } }; const O = RTCPeerConnection; window.RTCPeerConnection = class extends O { constructor(c) { super(c); window.pcs.push(this); } }; });
  await p.goto(URL_); await p.getByLabel("E-mail").fill(`${run}${id}@example.com`); await p.getByLabel("Password").fill(PASSWORD);
  await p.getByRole("button", { name: "Sign in" }).click(); await p.getByRole("button", { name: "Settings" }).waitFor();
  return p;
}
const button = (p, name) => p.getByRole("button", { name, exact: true });
const ring = async (p, group, kind, who) => { await p.locator(".list .row", { hasText: group }).click(); await button(p, kind).click(); await p.locator(".who-to-call .act", { hasText: who }).click(); };
const answer = (p) => button(p, "Answer").click();
const idle = (p) => p.locator(".call").waitFor({ state: "detached" });
const hears = (p) => until(() => p.evaluate(() => { const a = document.querySelector("audio"); return !!a?.srcObject?.getAudioTracks().some((t) => t.readyState === "live" && !t.muted) && a.currentTime > 0.3; }), "sound");
const sees = (p) => until(() => p.evaluate(() => { const v = document.querySelector(".call-video:not(.dimmed) video"); return v?.videoWidth > 0 && v.currentTime > 0.3; }), "picture");
const both = (f, ...l) => Promise.all(l.map(f));
const last = async (from) => (await db.collection("calls").where("from", "==", run + from).get()).docs.map((d) => d.data()).sort((a, b) => b.ts - a.ts)[0];

before(async () => {
  await wipe();
  const g = (id, name, groups) => person(run + id, name, { groups });
  await Promise.all([g("ann", "Ann", ["home"]), g("bob", "Bob", ["home"]), g("cat", "Cat", ["home"]), g("dan", "Dan", ["kunal"]), g("eve", "Eve", ["kunal"]), g("fay", "Fay", ["samrat"]), g("gus", "Gus", ["kiyansh"]), g("hal", "Hal", ["kiyansh"]), g("ida", "Ida", ["kiyansh"]), person(run + "jan", "Jan", { groups: ["gurvikaa"], role: "admin" }), g("kim", "Kim", ["gurvikaa"])]);
  browser = await chromium.launch({ executablePath: new URL("chrome.sh", import.meta.url).pathname, args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"] });
});
after(async () => { await browser.close(); process.exit(process.exitCode ?? 0); });

test("calls and camera", { concurrency: 4 }, async (t) => {
  const go = (name, ids, f) => t.test(name, { timeout: 80000 }, async () => {
    const pages = await Promise.all(ids.map(open));
    try { await f(...pages); for (const p of pages) assert.deepEqual(p.errors, []); }
    catch (e) { if (process.env.SHOTS) for (const [i, p] of pages.entries()) await p.screenshot({ path: `${process.env.SHOTS}/call-${ids[i]}.png` }).catch(() => {}); throw e; }
    finally { for (const p of pages) await p.context().close(); }
  });
  const shot = (p, name) => process.env.SHOTS && p.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
  await Promise.all([
    go("video call: ringing, sound and picture, chatting meanwhile, a third person is busy or left out", ["ann", "bob", "cat"], async (a, b, c) => {
      await ring(a, "Home", "Video call", "Bob"); await b.getByText("Incoming video call · Home").waitFor(); await shot(b, "incoming"); await shot(a, "ringing");
      assert.equal(await c.locator(".call").count(), 0);
      await answer(b); await both(hears, a, b); await both(sees, a, b); await shot(a, "video");
      await button(a, "Back to the chats").click(); await a.locator(".call-bar:visible", { hasText: "Tap to return to the call" }).waitFor(); await hears(a); await shot(a, "small");
      await a.getByLabel("Message", { exact: true }).fill("Talking now"); await button(a, "Send").click(); await c.locator(".list .row", { hasText: "Talking now" }).waitFor();
      await a.locator(".call-bar:visible").click(); await button(a, "Mute").click(); await button(a, "Unmute").waitFor(); await button(a, "Switch camera").click(); await sees(b);
      await ring(c, "Home", "Voice call", "Bob"); await c.getByText("Busy in another call").waitFor(); await idle(c); await sees(a);
      await button(a, "Hang up").click(); await both(idle, a, b); assert.deepEqual((await last("ann")).open, []); assert.equal(await a.locator(".call-bar").count(), 0);
    }),
    go("voice call: declined, given up, answered, connected anew, other device", ["dan", "eve", "eve"], async (d, e, e2) => {
      await ring(d, "Kunal", "Voice call", "Eve"); await both((p) => p.getByText("Incoming voice call · Kunal").waitFor(), e, e2);
      await button(e, "Decline").click(); await d.getByText("Call declined").waitFor(); await both(idle, d, e, e2); await until(async () => !(await last("dan")).open.length, "closed");
      const again = async () => { await button(d, "Voice call").click(); await d.locator(".who-to-call .act", { hasText: "Eve" }).click(); await button(e, "Answer").waitFor(); };
      await again(); await button(d, "Hang up").click(); await both(idle, d, e, e2);
      await again(); await answer(e); await idle(e2); await both(hears, d, e); assert.equal(await d.locator(".call video").count(), 0); await shot(d, "voice");
      await until(async () => /0:0[2-9]/.test(await d.locator(".call-who p").textContent()), "the time runs");
      await d.evaluate(() => { const p = window.pcs.at(-1); p.close(); Object.defineProperty(p, "connectionState", { value: "failed" }); p.onconnectionstatechange(); }); // as when a phone changes networks
      await d.locator(".call-who", { hasText: "Reconnecting…" }).waitFor(); await until(async () => (await last("dan")).answer.n === 2, "second connection"); await both(hears, d, e); await until(async () => /0:\d\d/.test(await d.locator(".call-who p").textContent()), "back");
      await button(e, "Hang up").click(); await d.getByText("Call ended").waitFor(); await both(idle, d, e);
    }),
    go("siren: only on the chosen phone, 10 seconds or until stopped, also during a call", ["gus", "hal", "ida"], async (g, h, i) => {
      const howls = (p) => p.evaluate(() => window.audios.some((x) => x.state === "running")), up = (p) => p.locator(".siren").waitFor(), off = (p) => p.locator(".siren").waitFor({ state: "detached" });
      await ring(g, "Kiyansh", "Siren", "Hal"); await up(h); const from = Date.now(); await until(() => howls(h), "sound"); await g.getByText("The siren is sounding on Hal's phone").waitFor(); await shot(h, "siren"); await shot(g, "sirenbar");
      assert.equal(await i.locator(".siren").count() + await g.locator(".siren").count(), 0);
      await off(h); const long = Date.now() - from; assert.ok(long > 8500 && long < 12000, "lasted " + long); assert.equal(await howls(h), false);
      await until(async () => !(await last("gus")).open.length, "closed");
      const again = async () => { await button(g, "Siren").click(); await g.locator(".who-to-call .act").first().waitFor(); await shot(g, "sirenwho");
        for (const theme of ["light", "dark"]) { // readable: the list sits inside the coloured bar
          const [ink, paper] = await g.evaluate((t) => { const r = document.documentElement, was = r.dataset.theme; r.dataset.theme = t; const lum = (c) => c.match(/\d+/g).slice(0, 3).reduce((a, x) => a + +x, 0) / 3; const v = [lum(getComputedStyle(document.querySelector(".who-to-call .act")).color), lum(getComputedStyle(document.querySelector(".who-to-call")).backgroundColor)]; if (was) r.dataset.theme = was; else delete r.dataset.theme; return v; }, theme);
          assert.ok(Math.abs(ink - paper) > 120, `${theme}: ${ink} on ${paper}`);
        }
        await g.locator(".who-to-call .act", { hasText: "Hal" }).click(); };
      await again(); await up(h); await button(h, "Stop").click(); await off(h); assert.equal(await howls(h), false); await until(async () => !(await last("gus")).open.length, "stopped");
      await button(g, "Voice call").click(); await g.locator(".who-to-call .act", { hasText: "Hal" }).click(); await answer(h); await both(hears, g, h);
      await ring(i, "Kiyansh", "Siren", "Hal"); await up(h); await button(h, "Stop").click(); await off(h); await hears(g); await button(h, "Hang up").click(); await both(idle, g, h);
    }),
    go("pictures: my own and, for an admin, the group's; the others see them", ["jan", "kim"], async (j, k) => {
      const wide = await j.evaluate(() => { const c = document.createElement("canvas"); c.width = 1200; c.height = 600; const g = c.getContext("2d"); g.fillStyle = "red"; g.fillRect(0, 0, 1200, 600); g.fillStyle = "blue"; g.fillRect(300, 0, 600, 600); return c.toDataURL("image/png").split(",")[1]; });
      const file = { name: "me.png", mimeType: "image/png", buffer: Buffer.from(wide, "base64") }, pick = (p) => p.locator(".picture + input").setInputFiles(file), has = (p, where) => p.locator(where + " img.avatar").first().waitFor();
      await button(j, "Settings").click(); await pick(j); await j.getByText("Picture saved").waitFor(); await has(j, ".picture"); await shot(j, "mypicture");
      const saved = (await db.doc("system/pictures").get()).get(run + "jan"); assert.ok(saved.length < 24000);
      const corner = await j.evaluate(async (u) => { const i = new Image(); i.src = u; await i.decode(); const c = document.createElement("canvas"); c.width = i.width; c.height = i.height; const g = c.getContext("2d"); g.drawImage(i, 0, 0); return [i.width, i.height, ...g.getImageData(4, 4, 1, 1).data]; }, saved);
      assert.deepEqual(corner.slice(0, 2), [256, 256]); assert.ok(corner[4] > 200 && corner[2] < 60, "the middle, not squeezed: " + corner);
      await button(j, "Back").click(); await j.locator(".list .row", { hasText: "Gurvikaa" }).click(); await j.getByLabel("Message", { exact: true }).fill("New picture"); await button(j, "Send").click();
      await j.getByRole("button", { name: "Gurvikaa, group info" }).click(); await pick(j); await j.getByText("Picture saved").waitFor(); await has(j, ".info-top");
      await has(k, ".list .row"); await k.locator(".list .row", { hasText: "Gurvikaa" }).click(); await has(k, ".line-msg"); await has(k, ".head"); await shot(k, "chatpicture");
      await k.getByRole("button", { name: "Gurvikaa, group info" }).click(); await has(k, ".info .row"); assert.equal(await k.locator(".info .picture").count(), 0); await shot(k, "infopicture");
      await button(j, "Change the group's picture").click(); await j.getByRole("menuitem", { name: "Remove picture" }).click(); await k.locator(".info-top span.avatar").waitFor();
    }),
    go("camera: a photo, a held video, several from the gallery", ["fay"], async (p) => {
      await p.locator(".list .row", { hasText: "Samrat" }).click(); await button(p, "Camera").click();
      const shutter = p.getByRole("button", { name: "Take photo, hold for video" }), ready = () => until(() => shutter.isEnabled(), "camera ready"), sent = async () => (await db.collection("groups/samrat/messages").get()).docs.map((d) => d.data());
      await ready(); await shot(p, "camera"); await shutter.click(); await p.getByAltText("Chosen photo").waitFor(); await shot(p, "photo");
      await button(p, "Start again").click(); await ready(); await shutter.click(); await button(p, "Send 1").click(); await p.locator(".camera").waitFor({ state: "detached" });
      await until(async () => (await sent()).filter((m) => m.type === "image").length === 1, "photo sent");
      await button(p, "Camera").click(); await ready(); await shutter.hover(); await p.mouse.down(); await p.waitForTimeout(2500); await shot(p, "recording"); await p.mouse.up();
      await button(p, "Send 1").click(); await until(async () => (await sent()).some((m) => m.type === "video" && m.media.ms !== undefined && m.media.w > 0), "video sent");
      await button(p, "Camera").click(); const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAICAYAAADA+m62AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC", "base64");
      await p.locator(".camera input[type=file]").setInputFiles(["a.png", "b.png", "c.png"].map((name) => ({ name, mimeType: "image/png", buffer: png })));
      await button(p, "Remove b.png").click(); await shot(p, "gallery"); await button(p, "Send 2").click();
      await until(async () => (await sent()).filter((m) => m.type === "image").length === 3, "gallery photos sent");
    }),
  ]);
});
