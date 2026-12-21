import { initializeApp } from "firebase/app";
import { connectAuthEmulator, getAuth } from "firebase/auth";
import {
  collection, connectFirestoreEmulator, doc, initializeFirestore, persistentLocalCache, persistentMultipleTabManager, Timestamp,
} from "firebase/firestore";
import { connectStorageEmulator, getStorage } from "firebase/storage";

const env = import.meta.env;
export const emulator = env.VITE_EMULATOR === "1";

export const app = initializeApp(
  emulator
    ? { apiKey: "demo", projectId: "demo-saini-talk", storageBucket: "demo-saini-talk.appspot.com", appId: "demo" }
    : {
        apiKey: env.VITE_FB_API_KEY, authDomain: env.VITE_FB_AUTH_DOMAIN, projectId: env.VITE_FB_PROJECT_ID,
        storageBucket: env.VITE_FB_STORAGE_BUCKET, messagingSenderId: env.VITE_FB_SENDER_ID, appId: env.VITE_FB_APP_ID,
      },
);
export const auth = getAuth(app);
// Firestore's own cache keeps unsent messages through a restart; chat history is in our database (db.ts).
export const fs = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
export const storage = getStorage(app);

if (emulator) {
  connectAuthEmulator(auth, "http://127.0.0.1:9098", { disableWarnings: true });
  connectFirestoreEmulator(fs, "127.0.0.1", 8086);
  connectStorageEmulator(storage, "127.0.0.1", 9198);
}

export const uid = () => auth.currentUser?.uid ?? "";
export const memberRef = (id: string) => doc(fs, "members", id);
export const privateRef = (id: string) => doc(fs, "private", id);
export const usageRef = doc(fs, "system", "storage");
export const messagesRef = (group: string) => collection(fs, "groups", group, "messages");

/** Server times are kept as microseconds, exact enough to resume listening without gaps. */
export const micros = (t: Timestamp) => t.seconds * 1_000_000 + Math.floor(t.nanoseconds / 1000);
export const fromMicros = (m: number) => new Timestamp(Math.floor(m / 1_000_000), (m % 1_000_000) * 1000);
export const nowMicros = () => Date.now() * 1000;
