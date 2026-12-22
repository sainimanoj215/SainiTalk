// The built app with its service worker, against the LOCAL emulators: offline start, updates, notifications.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { db, message, PASSWORD, person, wipe } from "./seed.mjs";
import { serve } from "./serve.mjs";

const dir = new URL("../dist-test", import.meta.url).pathname, id = "i" + Date.now().toString(36), PORT = 5192;
let server, browser, ctx, p;
const until = async (f, what, ms = 15000) => { for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 150))) { if (await f().catch(() => false)) return; if (Date.now() > end) throw new Error("waited too long: " + what); } };
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAICAYAAADA+m62AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC", "base64");

before(async () => {
  execFileSync(process.execPath, ["node_modules/vite/bin/vite.js", "build", "--mode", "development", "--outDir", "dist-test"], { cwd: new URL("..", import.meta.url), stdio: "ignore" });
  server = await serve(dir, PORT);
  await wipe();
  await person(id, "Ina");
  browser = await chromium.launch({ executablePath: new URL("chrome.sh", import.meta.url).pathname });
  ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ["notifications"] });
  p = await ctx.newPage(); p.setDefaultTimeout(15000);
  await p.goto(`http://localhost:${PORT}/`);
  await p.getByLabel("E-mail").fill(id + "@example.com"); await p.getByLabel("Password").fill(PASSWORD); await p.getByRole("button", { name: "Sign in" }).click();
  // The question comes by itself, and only until it is answered.
  await p.getByRole("button", { name: "Turn on" }).click(); await p.getByText("Notifications are on").waitFor();
  assert.equal(await p.locator(".offer").count(), 0); await p.reload();
  await p.locator(".list .row", { hasText: "Home" }).waitFor(); assert.equal(await p.locator(".offer").count(), 0);
  await p.locator(".list .row", { hasText: "Home" }).click();
});
after(async () => { await browser.close(); server.close(); process.exit(process.exitCode ?? 0); });

test("starts offline with messages and photos; what is sent offline survives closing the app", async () => {
  await p.locator("input[type=file]").setInputFiles({ name: "a.png", mimeType: "image/png", buffer: png });
  await p.getByRole("button", { name: "Open photo" }).waitFor(); await until(async () => !(await p.locator(".progress").count()), "photo sent");
  await message("home", id + "m", "x", "Xi", "Before going offline", 0); await p.locator(".bubble", { hasText: "Before going offline" }).waitFor();
  await until(() => p.evaluate(async () => (await (await caches.open("media-v1")).keys()).length > 0), "photo kept");
  await until(() => p.evaluate(async () => (await (await caches.open("app-v1")).keys()).filter((r) => r.url.includes("/assets/")).length >= 2), "app kept");
  await ctx.setOffline(true); server.close(); server.closeAllConnections();
  await p.reload();
  await p.locator(".bubble", { hasText: "Before going offline" }).waitFor();
  await until(() => p.locator(".thumb img").last().evaluate((i) => i.naturalWidth > 0), "photo shown offline");
  await p.getByLabel("Message", { exact: true }).fill("Typed offline"); await p.getByRole("button", { name: "Send", exact: true }).click(); await p.locator(".bubble", { hasText: "Typed offline" }).waitFor();
  await p.locator("input[type=file]").setInputFiles({ name: "b.png", mimeType: "image/png", buffer: png }); await p.locator(".progress").waitFor();
  await p.waitForTimeout(500);
  await p.close(); p = await ctx.newPage(); p.setDefaultTimeout(15000);
  await p.goto(`http://localhost:${PORT}/`); await p.locator(".list .row", { hasText: "Home" }).click();
  await p.locator(".bubble", { hasText: "Typed offline" }).waitFor(); await p.locator(".progress").waitFor();
  server = await serve(dir, PORT); await ctx.setOffline(false);
  await until(async () => (await db.collection("groups/home/messages").where("from", "==", id).get()).size === 3, "both sent after a restart", 40000);
});

test("a new version loads by itself, but not while typing", async () => {
  await p.getByLabel("Message", { exact: true }).fill("still typing");
  await writeFile(dir + "/version.json", '{"build":"newer"}');
  await writeFile(dir + "/index.html", (await readFile(dir + "/index.html", "utf8")).replace("</title>", "</title><meta name=\"newer\" />"));
  const isNew = () => p.evaluate(() => !!document.querySelector("meta[name=newer]"));
  // Ten minutes later, coming back to the app.
  const back = () => p.evaluate(() => { const n = Date.now; Date.now = () => n() + 11 * 60e3; document.dispatchEvent(new Event("visibilitychange")); Date.now = n; }).catch(() => {});
  await back(); await p.waitForTimeout(800); assert.equal(await isNew(), false);
  await p.getByLabel("Message", { exact: true }).fill(""); await p.waitForTimeout(100); await back();
  await until(isNew, "new version loaded");
  await p.locator(".bubble", { hasText: "Before going offline" }).waitFor(); // and the same chat is open
});

test("notifications: shown for another group, not for the open one; a tap opens the group", async () => {
  const cdp = await ctx.newCDPSession(p);
  let reg; cdp.on("ServiceWorker.workerRegistrationUpdated", (e) => { reg = e.registrations[0]?.registrationId ?? reg; });
  await cdp.send("ServiceWorker.enable"); await until(async () => reg !== undefined, "registration");
  const push = (data) => cdp.send("ServiceWorker.deliverPushMessage", { origin: `http://localhost:${PORT}`, registrationId: reg, data: JSON.stringify({ data }) });
  const shown = () => p.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => n.title + "|" + n.body));
  await push({ type: "message", group: "home", title: "Home", body: "Xi: hi" }); await p.waitForTimeout(800); assert.deepEqual(await shown(), []);
  await push({ type: "message", group: "kunal", title: "Kunal", body: "Xi: cake" }); await until(async () => (await shown())[0] === "Kunal|Xi: cake", "notification");
  await p.evaluate(async () => { await (await caches.open("opened")).put("/chat", new Response("kunal")); });
  await p.reload(); await p.getByRole("button", { name: /Kunal, group info/ }).waitFor();
});

test("a call rings again until it is over, but not while the app is on screen; then it shows as missed", async () => {
  const other = await ctx.newPage(), cdp = await ctx.newCDPSession(p);
  let reg; cdp.on("ServiceWorker.workerRegistrationUpdated", (e) => { reg = e.registrations[0]?.registrationId ?? reg; });
  await cdp.send("ServiceWorker.enable"); await until(async () => reg !== undefined, "registration");
  const push = (type, body) => cdp.send("ServiceWorker.deliverPushMessage", { origin: `http://localhost:${PORT}`, registrationId: reg, data: JSON.stringify({ data: { type, call: "x1", group: "home", title: "Xi", body } }) });
  const file = `http://localhost:${PORT}/logo-192.png`; await other.goto(file); // the same site, but not the app
  const shown = () => p.evaluate(async () => (await (await navigator.serviceWorker.getRegistration()).getNotifications({ tag: "call-x1" })).map((n) => [n.body, n.requireInteraction, n.timestamp]));
  await push("call", "Incoming voice call"); await p.waitForTimeout(800); assert.deepEqual(await shown(), []);
  await other.close(); await p.goto("about:blank"); await push("call", "Incoming voice call"); await p.waitForTimeout(500); await p.goto(`http://localhost:${PORT}/`);
  await until(async () => (await shown())[0]?.[1] === true, "rings"); const [[, , first]] = await shown();
  await until(async () => (await shown())[0]?.[2] > first, "rings again"); assert.equal((await shown()).length, 1);
  await push("missed", "Missed voice call"); await until(async () => (await shown())[0]?.[0] === "Missed voice call", "missed"); await p.waitForTimeout(6500);
  assert.deepEqual((await shown()).map((n) => n[0]), ["Missed voice call"]);
});

test("shared from another app: the group is chosen first, then text and files arrive; cancelling sends nothing", async () => {
  // What Android does after "Share": it posts a form to the address in the manifest.
  const { share_target: to } = JSON.parse(await readFile(dir + "/manifest.webmanifest", "utf8"));
  const share = async (fields, files = []) => {
    await p.evaluate(([to, fields]) => {
      const f = document.createElement("form"); f.action = to.action; f.method = to.method; f.enctype = to.enctype; f.id = "sharing";
      for (const [k, v] of Object.entries(fields)) { const i = document.createElement("input"); i.type = "hidden"; i.name = k; i.value = v; f.append(i); }
      const i = document.createElement("input"); i.type = "file"; i.multiple = true; i.name = to.params.files[0].name; f.append(i); document.body.append(f);
    }, [to, fields]);
    await p.locator("#sharing input[type=file]").setInputFiles(files);
    await Promise.all([p.waitForNavigation(), p.evaluate(() => document.getElementById("sharing").submit())]);
    await p.getByRole("heading", { name: "Send to…" }).waitFor();
  };
  const sent = async (g) => (await db.collection(`groups/${g}/messages`).where("from", "==", id).get()).docs.map((d) => d.data());
  const before = (await sent("samrat")).length, kept = () => p.evaluate(() => caches.has("shared"));

  await share({ text: "Look https://example.com/a", url: "https://example.com/a" }, [{ name: "one.png", mimeType: "image/png", buffer: png }, { name: "two.pdf", mimeType: "application/pdf", buffer: Buffer.from("x") }]);
  assert.equal(await p.getByRole("button", { name: "Choose a group" }).isDisabled(), true);
  await p.reload(); await p.getByRole("radio", { name: "Samrat" }).click(); // still there after a reload
  if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + "/share.png" });
  assert.equal((await sent("samrat")).length, before);
  await p.getByRole("button", { name: "Send to Samrat" }).click(); await p.getByRole("button", { name: /Samrat, group info/ }).waitFor();
  await until(async () => (await sent("samrat")).length === before + 3, "all three sent");
  const all = await sent("samrat"); assert.deepEqual(all.map((m) => m.type).sort(), ["file", "image", "text"]);
  assert.equal(all.find((m) => m.type === "text").text, "Look https://example.com/a"); assert.equal(all.find((m) => m.type === "file").media.name, "two.pdf");
  assert.equal(await kept(), false);

  await share({ title: "Only a title", text: "x".repeat(4500) });
  await p.getByRole("radio", { name: "Gurvikaa" }).click(); await p.getByRole("button", { name: "Send to Gurvikaa" }).click();
  await until(async () => (await sent("gurvikaa")).map((m) => m.text.length).sort().join() === "4000,500", "long text in two messages");

  await share({ text: "Never mind" }); await p.getByRole("button", { name: "Cancel sharing" }).click();
  await p.locator(".list .row", { hasText: "Home" }).waitFor(); await until(async () => !(await kept()), "forgotten"); await p.reload(); await p.locator(".list .row", { hasText: "Home" }).waitFor();
  assert.equal(await p.getByText("Never mind").count(), 0);
});
