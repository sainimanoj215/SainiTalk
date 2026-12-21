# Saini Talk

Family group chat (PWA) on Firebase. Plain words with the user, who isn't a developer. Low running cost comes first.
Real project: `saini-talk`. Never deploy to or change `chitchat-app-9slc5` (Soulmate, another app of the user).
Ask before publishing, deploying or deleting real data. Commit and push only when asked. Test with made-up accounts on the emulators.

## Where things are
- `firestore.rules`, `storage.rules`: who may do what. `functions/cleanup.js`: 30 days and 4.8 GB; `functions/index.js`: triggers, push.
- `web/src`: `session.ts` (account, groups, unread, read marks), `messageStore.ts` (local history), `outbox.ts` (sending),
  `ChatView.tsx`, `Screens.tsx` (settings, starred, members, group info), `App.tsx` (list). `web/public/sw.js`: offline, photos, push.
- `web/dev`: emulators, seed, tests, static server.

## Data
- `members/{uid}` name, status (waiting/approved/blocked), role, groups. `private/{uid}` email, tokens, muted, reads.
- `groups/{group}/messages/{id}` from, name, type, text, ts, updatedAt, starred, starredBy, deleted, hasMedia, media, mediaGone, reply.
- `system/storage` bytes. Files: `media/{group}/{uid}/{message}/file.*` and `thumb.jpg`.
- Group ids and limits are repeated: `model.ts`, `firestore.rules`, `storage.rules`, `functions/index.js`, `functions/cleanup.js`. Change all.

## Rules to keep
- Every message write sets `updatedAt`; devices listen from the newest one they have. The server's 30-day delete is not announced:
  devices keep their copy on purpose. Files removed early are announced by `mediaGone` + `updatedAt`.
- No documents per group: list preview and unread count come from IndexedDB. No typing indicator, presence, or timed writes.
- Read marks are the message's own time, never compared with pending server times (that once caused a write loop and a bill).
- Never update a document this device hasn't read yet: Firestore then reports it as missing for good.
- Only the server deletes files, through `removeFiles`, which also lowers the counter. There is no delete trigger, so nothing is
  subtracted twice. `trim` recounts the bucket before deleting anything; the counter alone never deletes.
- `trim` takes unstarred files first, then the oldest starred ones (the user's decision). The 30-day delete never takes starred ones.
- Clean-up deletes with `lastUpdateTime`, so a star added meanwhile wins.
- Uploads are refused in `storage.rules` past 4.9 GB (a burst before `trim` has run). Client code must not list or replace files.
- Bucket soft delete must be off (it keeps deleted files for 7 days, counted as stored). `fixBucket` does it at each clean-up.
- One scheduled job only: three are free per billing account, and Soulmate has one.

## Traps
- iOS 26: `innerHeight` shrinks with the keyboard; compare `visualViewport.height` with `documentElement.clientHeight`.
- iPhone Home Screen: `100%` can stop short of the bottom (`style.css` uses `100vh`), and the status-bar style is remembered
  from when the app was added. Don't go back to `black-translucent`.
- Icons are kept on devices: a new picture needs new file names (`dev/icons.swift`).
- Safari has no `overflow-anchor`. On iPhone notifications need the Home Screen app and every push must show something.
- firebase-tools 14.0 can't run these functions in the emulator, and 15 needs Java 21: `dev/emulators.sh` uses 14.27.
- Node here is x64 on Apple silicon: start Chrome with `dev/chrome.sh`.
- `firebase.json` pins the database location; without it newer tools create the database in nam5.
- The tests wipe the emulators. The emulators don't check indexes (`firestore.indexes.json`) or bucket settings.
