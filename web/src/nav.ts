import { Store } from "./store";

export type Route =
  | { name: "list" } | { name: "settings" } | { name: "starred" } | { name: "members" } | { name: "new-group" }
  | { name: "chat"; id: string; at?: { id: string; ts: number } } | { name: "info"; id: string };

export const route = new Store<Route>((history.state as Route | null)?.name ? history.state : { name: "list" });
if (!history.state?.name) history.replaceState(route.value, "", "/");

// The browser's Back button works; the address stays the same.
export function go(r: Route, replace = false) {
  if (replace) history.replaceState(r, ""); else history.pushState(r, "");
  route.set(r);
}
/** To a group from anywhere: from another chat it takes its place, so Back always leads to the list. */
export const openChat = (id: string, at?: { id: string; ts: number }) => go({ name: "chat", id, at }, route.value.name === "chat");
export const back = () => { if (history.length > 1) history.back(); else go({ name: "list" }, true); };
addEventListener("popstate", (e) => route.set((e.state as Route | null)?.name ? e.state : { name: "list" }));
