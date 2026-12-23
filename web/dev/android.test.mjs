// The Android app (test version) on an emulator, against the LOCAL emulators: ANDROID_SERIAL=emulator-5590 node --test dev/android.test.mjs
// Pushes are handed in by the test version's TestPush, with the same short permission that Google's real ones give.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { _android, chromium } from "playwright-core";
import { db, message, PASSWORD, person, Timestamp, wipe } from "./seed.mjs";
import { serve } from "./serve.mjs";

const PKG = "app.web.sainitalk", SERIAL = process.env.ANDROID_SERIAL, ADB = process.env.HOME + "/Library/Android/sdk/platform-tools/adb";
if (!/^emulator-/.test(SERIAL ?? "")) throw new Error("Set ANDROID_SERIAL to an emulator");
const adb = (...a) => execFileSync(ADB, ["-s", SERIAL, ...a], { maxBuffer: 1e8 }), sh = (c) => adb("shell", c).toString();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 20000) => { for (const end = Date.now() + ms; ; await wait(250)) { let v; try { v = await f(); } catch { /* again */ } if (v) return v; if (Date.now() > end) throw new Error("waited too long: " + what); } };
const shot = (name) => { if (process.env.SHOTS) writeFileSync(`${process.env.SHOTS}/${name}.png`, adb("exec-out", "screencap", "-p")); };
const q = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
const push = (d) => { sh(`cmd deviceidle tempwhitelist -d 10000 ${PKG}`); sh(`am broadcast -n ${PKG}/.TestPush ${Object.entries(d).map(([k, v]) => `--es ${k} ${q(v)}`).join(" ")}`); };
const top = () => sh("dumpsys activity activities | grep -m1 -E 'topResumedActivity|mResumedActivity'");
const locked = () => /mDreamingLockscreen=true|isKeyguardShowing=true|mShowingLockscreen=true/.test(sh("dumpsys window | grep -iE 'mDreamingLockscreen|isKeyguardShowing|mShowingLockscreen'"));
const alarm = () => +/STREAM_ALARM:[\s\S]*?streamVolume:(\d+)/.exec(sh("dumpsys audio"))[1];
const playing = () => /usage=USAGE_ALARM[^\n]*state:started|state:started[^\n]*USAGE_ALARM/.test(sh("dumpsys audio"));
const notes = () => sh("dumpsys notification --noredact | grep -E 'android.title|android.text='");
/** Closed by Android to save memory, or swiped away: the same for a push. */
const close = async () => { sh("input keyevent HOME"); await until(() => { sh(`am kill ${PKG}`); return !sh(`pidof ${PKG} || true`).trim(); }, "app closed"); };
const lock = () => { sh("input keyevent SLEEP"); };
const unlock = () => { sh("input keyevent WAKEUP"); sh("wm dismiss-keyguard"); };
const tap = async (words) => { // a native button, found by its text
  const at = await until(() => { sh("uiautomator dump /sdcard/ui.xml"); return new RegExp(`text="(?:${words})"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`, "i").exec(sh("cat /sdcard/ui.xml")); }, "button " + words);
  sh(`input tap ${(+at[1] + +at[3]) >> 1} ${(+at[2] + +at[4]) >> 1}`);
};
const doc = async (more) => { const ref = db.collection("calls").doc(); await ref.set({ from: "anna", to: "ben", name: "Anna", toName: "Ben", group: "home", video: false, state: "ringing", open: ["anna", "ben"], ts: Timestamp.now(), ...more }); return ref; };
const state = async (ref) => (await ref.get()).get("state");
const sirenPush = (id) => push({ type: "siren", call: id, group: "home", title: "Siren", body: "Anna is sounding the siren for you · Home" });

let server, device, p, browser;
const page = async () => { p = await (await device.webView({ pkg: PKG }, { timeout: 20000 })).page(); p.setDefaultTimeout(20000); return p; };
const open = async () => { unlock(); sh(`am start -n ${PKG}/.MainActivity`); await page(); await p.locator(".list .row", { hasText: "Home" }).waitFor(); };

before(async () => {
  execFileSync(process.execPath, ["node_modules/vite/bin/vite.js", "build", "--mode", "development", "--outDir", "dist-test"], { cwd: new URL("..", import.meta.url), stdio: "ignore" });
  server = await serve(new URL("../dist-test", import.meta.url).pathname, 5191);
  await wipe();
  await Promise.all([person("anna", "Anna", { role: "admin" }), person("ben", "Ben")]);
  await message("home", "m1", "anna", "Anna", "Hello from Anna", 5);
  sh(`pm uninstall ${PKG} || true`);
  adb("install", "-r", new URL("../../android/app/build/outputs/apk/debug/app-debug.apk", import.meta.url).pathname);
  for (const port of [5191, 9098, 8086, 9198, 5002]) adb("reverse", `tcp:${port}`, `tcp:${port}`);
  sh("locksettings set-pin 1234 >/dev/null 2>&1 || true"); sh("locksettings clear --old 1234 >/dev/null 2>&1 || true");
  device = (await _android.devices()).find((d) => d.serial() === SERIAL);
  unlock(); sh(`am start -n ${PKG}/.MainActivity`); await page();
  await p.getByLabel("E-mail").fill("ben@example.com"); await p.getByLabel("Password").fill(PASSWORD); await p.getByRole("button", { name: "Sign in" }).click();
  await p.getByRole("button", { name: "Turn on" }).click(); shot("a-ask"); await tap("Allow"); await p.getByText("Notifications are on").waitFor();
  await until(async () => (await db.doc("private/ben").get()).get("tokens")?.includes("debug-token"), "token saved");
}, { timeout: 100000 });
after(async () => { sh("cmd audio set-ringer-mode NORMAL || true"); await device?.close(); await browser?.close(); server.close(); process.exit(process.exitCode ?? 0); });

test("siren with the app closed, the phone locked and silent: 10 seconds, full volume, then as before", async () => {
  sh("cmd audio set-ringer-mode SILENT || cmd media_session volume --stream 2 --set 0 || true");
  sh("cmd media_session volume --stream 4 --set 2 || true"); const quiet = alarm();
  await close(); lock(); await wait(1000);
  const c = await doc({ siren: true }), began = Date.now(); sirenPush(c.id);
  await until(playing, "sound", 8000); assert.ok(alarm() > quiet, `full volume: ${alarm()} was ${quiet}`);
  await until(() => /SirenActivity/.test(top()), "over the lock screen"); await wait(700); shot("a-siren");
  await until(async () => (await state(c)) === "on", "sender told");
  await until(() => !playing(), "it ends", 15000); const ms = Date.now() - began; assert.ok(ms > 9000 && ms < 16000, "about 10 seconds: " + ms);
  await until(async () => (await state(c)) === "ended", "over for the sender"); assert.equal(alarm(), quiet); assert.doesNotMatch(top(), /MainActivity/);
  sirenPush(c.id); await wait(1500); assert.equal(playing(), false, "each siren once");
});
test("siren: Stop on the screen, and in the app itself", async () => {
  await close(); lock(); await wait(800);
  const c = await doc({ siren: true }); sirenPush(c.id); await until(playing, "sound"); await tap("Stop"); await until(() => !playing(), "stopped", 5000);
  await until(async () => (await state(c)) === "ended", "sender told");
  await open();
  const d = await doc({ siren: true }); await until(playing, "heard by the open app"); sirenPush(d.id); assert.equal(await state(d), "on"); await tap("Stop");
  await until(async () => (await state(d)) === "ended", "ended"); await until(() => !playing(), "quiet");
  const e = await doc({ siren: true }); await until(playing, "a third"); await e.update({ state: "ended", open: [] }); await until(() => !playing(), "stopped on another device", 5000);
});
test("nobody else can answer for this phone", async () => {
  const c = await doc({ siren: true, to: "anna", from: "ben", open: ["ben", "anna"] }), post = (b, method = "POST") => fetch("http://127.0.0.1:5002/demo-saini-talk/us-central1/sirenState", { method, headers: { "Content-Type": "application/json" }, body: method === "GET" ? undefined : JSON.stringify(b) }).then((r) => r.status);
  assert.equal(await post({ id: c.id, token: "debug-token", state: "ended" }), 403); assert.equal(await post({ id: c.id, token: "", state: "on" }), 400);
  assert.equal(await post({ id: "../private/ben", token: "x", state: "on" }), 400); assert.equal(await post({ id: c.id, token: "x", state: "declined" }), 400); assert.equal(await post({}, "GET"), 400);
  assert.equal(await state(c), "ringing");
});
test("messages: a notification opens its chat; none for the chat on screen", async () => {
  await close(); await wait(500); push({ type: "message", group: "home", title: "Home", body: "Anna: Dinner?" }); await until(() => /Dinner\?/.test(notes()), "notification");
  sh("cmd statusbar expand-notifications"); await wait(1200); shot("a-note"); await tap("Anna: Dinner\\?"); await page(); await p.locator(".bubble", { hasText: "Hello from Anna" }).waitFor();
  await until(() => !/Dinner/.test(notes()), "gone once read"); push({ type: "message", group: "home", title: "Home", body: "Anna: Again" }); push({ type: "message", group: "kunal", title: "Kunal", body: "Anna: Elsewhere" });
  await until(() => /Elsewhere/.test(notes()), "another chat"); assert.doesNotMatch(notes(), /Again/); shot("a-chat");
  sh("input keyevent BACK"); await p.locator(".list .row", { hasText: "Home" }).waitFor(); assert.equal(await p.locator(".bubble").count(), 0);
});
test("something shared from another app", async () => {
  sh(`am start -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT ${q("Look at this")} ${PKG}/.MainActivity`);
  await p.getByRole("radio", { name: "Kunal" }).click(); await p.getByRole("button", { name: "Send to Kunal" }).click();
  await until(async () => (await db.collection("groups/kunal/messages").where("text", "==", "Look at this").get()).size === 1, "text sent");
  sh("screencap -p /sdcard/Pictures/shared.png"); sh("content call --uri content://media --method scan_volume --arg external_primary >/dev/null");
  const id = await until(() => /_id=(\d+)/.exec(sh("content query --uri content://media/external/images/media --projection _id --where \"_display_name='shared.png'\""))?.[1], "picture in the gallery");
  sh(`am start -a android.intent.action.SEND -d content://media/external/images/media/${id} -t image/png --eu android.intent.extra.STREAM content://media/external/images/media/${id} --grant-read-uri-permission ${PKG}/.MainActivity`);
  await p.locator(".shared img").waitFor(); shot("a-share"); await p.getByRole("radio", { name: "Kunal" }).click(); await p.getByRole("button", { name: "Send to Kunal" }).click();
  await until(async () => (await db.collection("groups/kunal/messages").where("type", "==", "image").get()).docs.some((d) => d.get("media")?.url), "picture sent", 30000);
});
/** Where a call is heard now, as Android sees it. */
const route = () => /Active communication device:.*?type:(\w+)/.exec(sh("dumpsys audio"))?.[1] ?? "";
test("a call rings the closed, locked and silent phone; answered at the ear, then on the speaker", async () => {
  sh("cmd audio set-ringer-mode SILENT || true"); sh(`pm grant ${PKG} android.permission.RECORD_AUDIO`); sh(`pm grant ${PKG} android.permission.CAMERA`);
  browser = await chromium.launch({ executablePath: new URL("chrome.sh", import.meta.url).pathname, args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });
  const a = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage(); a.setDefaultTimeout(20000); await a.goto("http://localhost:5191/");
  await a.getByLabel("E-mail").fill("anna@example.com"); await a.getByLabel("Password").fill(PASSWORD); await a.getByRole("button", { name: "Sign in" }).click(); await a.locator(".list .row", { hasText: "Home" }).click();
  const ring = async (what) => {
    await a.getByRole("button", { name: what }).click(); await a.locator(".who-to-call .act", { hasText: "Ben" }).click();
    const c = await until(async () => (await db.collection("calls").where("state", "==", "ringing").where("to", "==", "ben").get()).docs[0], "call");
    push({ type: "call", call: c.id, group: "home", title: "Anna", body: `Incoming ${what.toLowerCase()} · Home` }); return c.ref;
  };
  await close(); lock(); await wait(800); const quiet = alarm();
  const c = await ring("Voice call"); await until(playing, "rings on silent", 8000);
  await until(() => /MainActivity/.test(top()), "opens over the lock screen"); await page(); await p.getByRole("button", { name: "Answer" }).waitFor(); shot("a-ring"); assert.ok(playing(), "still rings");
  await p.getByRole("button", { name: "Answer" }).click(); await until(() => !playing(), "quiet once answered", 5000); assert.equal(alarm(), quiet, "alarm volume as before");
  await until(async () => (await state(c)) === "on", "answered"); await until(() => /CallService/.test(sh(`dumpsys activity services ${PKG}`)), "stays on behind other apps"); await a.locator(".call", { hasText: /0:0\d/ }).waitFor();
  // Emulators have no earpiece (SpeakerTest.kt tests the choice), and Chromium plays calls as music there: it wants a hardware
  // echo canceller to play them as voice, which alone goes to the ear. So that needs a real phone.
  const loud = p.getByRole("button", { name: "Speaker" }); assert.equal(await loud.getAttribute("aria-pressed"), "false"); await loud.click(); assert.equal(await loud.getAttribute("aria-pressed"), "true"); await wait(3000); shot("a-call");
  assert.equal(route(), "speaker"); await loud.click(); assert.equal(await loud.getAttribute("aria-pressed"), "false");
  await p.getByRole("button", { name: "Hang up" }).click(); await until(async () => (await state(c)) === "ended", "over"); await until(() => !/ServiceRecord[^\n]*CallService/.test(sh(`dumpsys activity services ${PKG}`)), "service gone"); await until(() => !/mAudioModeOwner[^\n]*IN_COMMUNICATION/.test(sh("dumpsys audio")), "phone as before");
  // Given up by the caller, declined, and with the app open: it stops ringing each time.
  await close(); lock(); await wait(800); const d = await ring("Voice call"); await until(playing, "rings again"); await a.getByRole("button", { name: "Hang up" }).click(); await until(async () => (await state(d)) === "ended", "given up"); push({ type: "missed", call: d.id, group: "home", title: "Anna", body: "Missed voice call" }); await until(() => !playing(), "stops", 5000); await until(() => /Missed voice call/.test(notes()), "missed call shown");
  unlock(); sh(`am start -n ${PKG}/.MainActivity`); await page(); await p.locator(".home").waitFor(); const e = await ring("Video call"); await until(playing, "rings in the open app"); await p.getByRole("button", { name: "Decline" }).click(); await until(() => !playing(), "stops when declined", 5000); await until(async () => (await state(e)) === "declined", "declined"); push({ type: "call", call: e.id, group: "home", title: "Anna", body: "late" }); await wait(1500); assert.equal(playing(), false, "a late push doesn't ring");
});
