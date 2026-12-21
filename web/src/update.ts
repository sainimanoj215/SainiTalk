import { outgoing } from "./outbox";
import { ios } from "./push";

declare const __BUILD__: string;
let checked = 0, waiting = "";
/** Set while something would be lost by reloading: text in the message box, a recording. */
export const busy = new Set<string>();

/** A newer version online is loaded by itself, as soon as nothing is being typed or sent. */
export async function updateIfNew() {
  if (import.meta.env.DEV) return;
  if (!waiting) {
    if (Date.now() - checked < 10 * 60_000) return;
    checked = Date.now();
    try {
      const { build } = await (await fetch("/version.json", { cache: "no-store" })).json();
      // Reload once per version: if the old files still arrive, trying again and again would never end.
      if (build !== __BUILD__ && build !== sessionStorage.getItem("tried")) waiting = build;
    } catch { return; /* offline */ }
  }
  if (!waiting || busy.size || outgoing.value.some((m) => !m.failed)) return;
  sessionStorage.setItem("tried", waiting);
  waiting = "";
  location.reload();
}
document.addEventListener("visibilitychange", () => void updateIfNew());
setInterval(() => { if (!document.hidden) void updateIfNew(); }, 60_000); // asks the server every 10 minutes at most

export async function startServiceWorker() {
  // In development it would keep old files; it is tested with `npm run build` and `npm run test:installed`.
  if (!("serviceWorker" in navigator) || import.meta.env.DEV) return;
  await navigator.serviceWorker.register("/sw.js" + (ios() ? "?ios" : ""), { updateViaCache: "none" }).catch((e) => console.warn("service worker", e));
}
