import { createRoot } from "react-dom/client";
import { App } from "./App";
import { openChat, route } from "./nav";
import { me } from "./session";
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
const view = window.visualViewport;
function fit() {
  if (!view || view.scale > 1.01) return; // zoomed in by the user
  // Not innerHeight: since iOS 26 it shrinks together with the visible part.
  const covered = document.documentElement.clientHeight - view.height > 80;
  document.documentElement.classList.toggle("keyboard", covered);
  document.getElementById("root")!.style.height = covered ? `${view.height}px` : "";
  if (covered) scrollTo(0, 0);
}
view?.addEventListener("resize", fit);
view?.addEventListener("scroll", fit);

createRoot(document.getElementById("root")!).render(<App />);
void openFromNotification();
void startServiceWorker();
void updateIfNew();
void navigator.storage?.persist?.(); // ask the browser not to clear the local database when space runs low
