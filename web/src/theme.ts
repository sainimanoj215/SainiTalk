import { Store } from "./store";

export const THEMES = ["dark", "light", "system"] as const;
export type Theme = (typeof THEMES)[number];
/** Follows the device unless the user picks something else. */
export const theme = new Store<Theme>((localStorage.getItem("theme") as Theme) || "system");
const system = matchMedia("(prefers-color-scheme: dark)");
export function applyTheme(t: Theme = theme.value) {
  localStorage.setItem("theme", t);
  theme.set(t);
  document.documentElement.dataset.theme = t === "system" ? (system.matches ? "dark" : "light") : t;
}
system.addEventListener("change", () => applyTheme());
