import { createRoot } from "react-dom/client";
import { App } from "./App";
import { native } from "./native";
import { openChat, route } from "./nav";
import { installed } from "./push";
import { me } from "./session";
import { loadShared } from "./Share";
import "./style.css";
import { applyTheme } from "./theme";
import { startServiceWorker, updateIfNew } from "./update";

applyTheme();

/** A tapped notification leaves the group to open (see public/sw.js). */
async function openFromNotification() {
  const c = await caches.open("opened").catch(() => undefined), hit = await c?.match("/chat");
  if (!hit) return;
  await c!.delete("/chat");
  const id = await hit.text();
  if (!(route.value.name === "chat" && route.value.id === id)) openChat(id);
}
navigator.serviceWorker?.addEventListener("message", (e) => {
  if (e.data?.type === "open") void openFromNotification();
  // The app is on screen: show the notification only if that chat isn't open.
  if (e.data?.type === "message" && !(route.value.name === "chat" && route.value.id === e.data.group) && me.value?.status === "approved")
    void navigator.serviceWorker.ready.then((r) => r.showNotification(e.data.title, e.data.options));
});

// iPhone keyboards cover the page instead of making it smaller: keep the app inside the part that can be seen.
const view = window.visualViewport, root = document.documentElement;
if (installed() && /iPhone/.test(navigator.userAgent)) { root.classList.add("home-screen"); root.style.setProperty("--screen", `${screen.height}px`); }
let free = 0, width = 0; // the height without a keyboard
function fit() {
  if (!view || view.scale > 1.01) return; // zoomed in by the user
  if (width !== innerWidth) { width = innerWidth; free = 0; } // turned
  free = Math.max(free, view.height);
  // On the Home Screen only a keyboard changes the height, even if just by its small strip; in a browser its bars do too.
  // Not innerHeight: since iOS 26 it shrinks together with the visible part.
  const covered = installed() ? free - view.height > 3 : root.clientHeight - view.height > 80;
  root.classList.toggle("keyboard", covered);
  document.getElementById("root")!.style.height = covered ? `${view.height}px` : "";
  if (scrollY || covered) scrollTo(0, 0); // the page itself never scrolls
}
fit();
view?.addEventListener("resize", fit);
view?.addEventListener("scroll", fit);

createRoot(document.getElementById("root")!).render(<App />);
/** The Android app was opened by a notification or by sharing something. */
function openFromAndroid() {
  const id = native?.takeOpen();
  if (id && !(route.value.name === "chat" && route.value.id === id)) openChat(id);
}
if (native) (window as { onNativeOpen?: () => void }).onNativeOpen = () => { openFromAndroid(); void loadShared().catch((e) => console.warn("shared", e)); };
openFromAndroid();
void openFromNotification();
void loadShared().catch((e) => console.warn("shared", e));
void startServiceWorker();
void updateIfNew();
void navigator.storage?.persist?.(); // ask the browser not to clear the local database when space runs low
