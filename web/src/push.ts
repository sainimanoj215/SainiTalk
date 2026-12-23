import { arrayRemove, arrayUnion, updateDoc } from "firebase/firestore";
import { app, emulator, privateRef, uid } from "./firebase";
import { native, nativeToken } from "./native";

/** Notifications through Firebase Cloud Messaging. Each device's token is in private/{uid}.tokens. */
const VAPID = import.meta.env.VITE_FB_VAPID_KEY as string | undefined;

export const ios = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
export const installed = () => matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

/** Why notifications can't be turned on here, or undefined if they can. */
export function pushProblem(): string | undefined {
  if (native) return;
  if (ios() && !installed()) return "On iPhone, first add the app to the Home Screen: Share, then Add to Home Screen";
  if (!supported()) return "This browser doesn't support notifications";
  if (emulator || !VAPID) return "Not available in this version";
  if (Notification.permission === "denied") return "Notifications are blocked for this site in the browser's settings";
}

const supported = () => "Notification" in window && "PushManager" in window && "serviceWorker" in navigator;
/** What the chat list should offer: turning notifications on, or how to get them on an iPhone. Once per sign-in. */
export function pushOffer(): "ask" | "install" | undefined {
  if (pushOn() || localStorage.getItem("pushAsked")) return;
  if (native) return "ask";
  if (ios() && !installed()) return "install";
  if (supported() && (emulator || VAPID) && Notification.permission !== "denied") return "ask";
}
export const pushAnswered = () => localStorage.setItem("pushAsked", "1");

/** Whether asking again is no use. */
export const pushRefused = () => (native ? !native.mayPush() : Notification.permission !== "granted");

async function token() {
  if (native) return nativeToken();
  const { getMessaging, getToken } = await import("firebase/messaging");
  return getToken(getMessaging(app), { vapidKey: VAPID, serviceWorkerRegistration: await navigator.serviceWorker.ready });
}
export const pushOn = () => localStorage.getItem("push") === "1";

/** Call from a tap: browsers only show the question then. */
export async function startPush() {
  if (!native && (await Notification.requestPermission()) !== "granted") throw new Error("Notifications weren't allowed");
  if (emulator && !native) return localStorage.setItem("push", "1"); // no real notifications there
  const t = await token();
  await updateDoc(privateRef(uid()), { tokens: arrayUnion(t) });
  localStorage.setItem("push", "1");
  localStorage.setItem("pushToken", t);
}
/** The browser may replace its token at any time: save the current one at each start. */
let refreshed = false;
export async function refreshPush() {
  if (refreshed || !pushOn() || pushProblem() || pushRefused()) return;
  refreshed = true;
  const t = await token(), old = localStorage.getItem("pushToken");
  if (t === old) return;
  await updateDoc(privateRef(uid()), { tokens: arrayUnion(t) });
  if (old) await updateDoc(privateRef(uid()), { tokens: arrayRemove(old) });
  localStorage.setItem("pushToken", t);
}
export async function stopPush() {
  const t = localStorage.getItem("pushToken");
  localStorage.removeItem("push");
  localStorage.removeItem("pushToken");
  if (!t || pushProblem()) return;
  await updateDoc(privateRef(uid()), { tokens: arrayRemove(t) });
  if (native) return native.stopPush();
  const { deleteToken, getMessaging } = await import("firebase/messaging");
  await deleteToken(getMessaging(app));
}
