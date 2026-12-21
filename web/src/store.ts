import { useSyncExternalStore } from "react";

/** A value React components can follow. */
export class Store<T> {
  private subs = new Set<() => void>();
  constructor(public value: T) {}
  set(v: T) { if (v !== this.value) { this.value = v; this.subs.forEach((f) => f()); } }
  subscribe = (f: () => void) => { this.subs.add(f); return () => { this.subs.delete(f); }; };
  get = () => this.value;
}
export const useStore = <T,>(s: Store<T>) => useSyncExternalStore(s.subscribe, s.get);

export const toast = new Store("");
let toastTimer = 0;
export function say(text: string) {
  toast.set(text);
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.set(""), 3500);
}
