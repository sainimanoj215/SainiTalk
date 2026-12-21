// Offline start, kept photos, and notifications. Plain JavaScript, served as it is.
const APP = "app-v1", MEDIA = "media-v1", MAX_MEDIA = 600;
const IOS = location.search === "?ios";

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(APP).then((c) => c.add(new Request("/", { cache: "reload" }))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (![APP, MEDIA, "opened"].includes(k)) await caches.delete(k);
    // Save this version's files now, not at the next visit.
    const c = await caches.open(APP), page = await c.match("/");
    if (page) await tidy(c, await page.text()).catch(() => {});
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (e) => {
  const { request } = e, url = new URL(request.url);
  if (request.method !== "GET") return;
  if (request.mode === "navigate") return e.respondWith(page(e));
  if (url.origin === location.origin) {
    // Built files have their content's fingerprint in the name, so a saved one is never out of date.
    if (url.pathname.startsWith("/assets/") || /\.png$/.test(url.pathname)) e.respondWith(keep(e, APP));
    return;
  }
  // Photos: downloaded once per device, and still there after the server removed them. Videos and voice notes stream.
  if (request.destination === "image" && /^\/v0\/b\/.+\/o\//.test(url.pathname)) e.respondWith(keep(e, MEDIA, MAX_MEDIA));
});

/** The newest page from the server, so updates arrive by themselves; the saved one when offline or slow. */
async function page(e) {
  const cache = await caches.open(APP);
  const fresh = fetch(new Request("/", { cache: "no-cache" })).then(async (r) => {
    if (r.ok) { await cache.put("/", r.clone()); e.waitUntil(tidy(cache, await r.clone().text())); }
    return r;
  });
  e.waitUntil(fresh.catch(() => {}));
  const saved = await cache.match("/");
  if (!saved) return fresh;
  const late = new Promise((ok) => setTimeout(() => ok(saved), 3000));
  return Promise.race([fresh.then((r) => (r.ok ? r : saved), () => saved), late]);
}
/** Saves the files this version needs up front (so it opens offline) and drops those of older versions. */
async function tidy(cache, html) {
  const need = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  await Promise.all(need.map(async (u) => { if (!(await cache.match(u))) await cache.add(u); }));
  const old = (await cache.keys()).filter((r) => new URL(r.url).pathname.startsWith("/assets/"));
  // Parts loaded on demand aren't in the page itself: keep a few extra instead of guessing.
  for (const r of old.slice(0, Math.max(0, old.length - 30))) if (!need.includes(new URL(r.url).pathname)) await cache.delete(r);
}
async function keep(e, name, max) {
  const cache = await caches.open(name), hit = await cache.match(e.request);
  if (hit) return hit;
  // Other addresses hide whether a photo really arrived unless asked this way.
  const r = await (max ? fetch(e.request.url, { mode: "cors", credentials: "omit" }).catch(() => fetch(e.request)) : fetch(e.request));
  if (r.ok || r.type === "opaque") e.waitUntil(cache.put(e.request, r.clone()).then(async () => {
    if (!max) return;
    const keys = await cache.keys();
    for (const k of keys.slice(0, Math.max(0, keys.length - max))) await cache.delete(k);
  }).catch(() => {}));
  return r;
}

self.addEventListener("push", (e) => e.waitUntil(show(e)));
async function show(e) {
  let d = {};
  try { d = e.data.json().data || {}; } catch { /* still show something: browsers require it */ }
  const options = { icon: "/logo-192.png", badge: "/logo-192.png", body: d.body || "New message", tag: d.group || d.type || "message", renotify: true, data: { group: d.group } };
  const open = (await self.clients.matchAll({ type: "window" })).find((c) => c.visibilityState === "visible");
  // The app is on screen: it decides, by which chat is open. iPhones stop pushes that show nothing, so there always show.
  if (open && !IOS) return open.postMessage({ type: "message", group: d.group, title: d.title || "Saini Talk", options });
  if (!open) try { await self.navigator.setAppBadge?.(); } catch { /* not supported */ }
  return self.registration.showNotification(d.title || "Saini Talk", options);
}
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const group = e.notification.data && e.notification.data.group;
    if (group) await (await caches.open("opened")).put("/chat", new Response(group));
    const open = (await self.clients.matchAll({ type: "window" }))[0];
    if (!open) return self.clients.openWindow("/");
    await open.focus();
    open.postMessage({ type: "open" });
  })());
});
