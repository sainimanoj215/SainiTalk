import { Store } from "./store";

/** The Android app (android/) shows this same web app and adds what browsers can't do. Undefined everywhere else. */
/** Where a call is heard: at the ear (or a headset), from the speaker, or for video a headset or else the speaker. */
export type Where = "ear" | "loud" | "auto";
interface Native {
  askPush(): void; mayPush(): boolean; stopPush(): void;
  mayFillScreen(): boolean; askFillScreen(): void;
  /** The chat on screen, which needs no notifications. */
  chat(group: string): void;
  clear(tag: string): void;
  /** False if it already sounded on this phone. */
  siren(id: string, text: string): boolean; stopSiren(id: string): void;
  call(state: "ringing" | "on" | "", video: boolean): void;
  /** Since 1.1. */
  ring?(id: string, title: string, body: string, group: string): boolean; stopRing?(id: string): void; ringingNow?(): string; speaker?(where: Where): void;
  takeOpen(): string; takeShared(): string;
}
const w = window as unknown as { SainiNative?: Native; onNativePush?: (token: string) => void };
export const native = w.SainiNative;

/** Asks for permission if needed. This phone's address for notifications, or an error. */
export const nativeToken = () => new Promise<string>((ok, no) => {
  w.onNativePush = (t) => (t ? ok(t) : no(new Error("Notifications weren't allowed")));
  native!.askPush();
});
/** Changes when the person comes back from the phone's settings. */
export const mayFillScreen = new Store(native?.mayFillScreen() ?? true);
if (native) document.addEventListener("visibilitychange", () => mayFillScreen.set(native.mayFillScreen()));
