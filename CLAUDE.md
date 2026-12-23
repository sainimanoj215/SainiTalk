# Saini Talk

Family group chat (PWA) on Firebase. Plain words with the user, who isn't a developer. Low running cost comes first.
Real project: `saini-talk`. Never deploy to or change `chitchat-app-9slc5` (Soulmate, another app of the user).
Ask before publishing, deploying or deleting real data. Commit and push only when asked. Test with made-up accounts on the emulators.

## Where things are
- `firestore.rules`, `storage.rules`: who may do what. `functions/cleanup.js`: 30 days and 4.8 GB; `functions/index.js`: triggers, push.
- `web/src`: `session.ts` (account, groups, unread, read marks), `messageStore.ts` (local history), `outbox.ts` (sending),
  `ChatView.tsx`, `Screens.tsx` (settings, starred, members, group info), `App.tsx` (list). `web/public/sw.js`: offline, photos, push, sharing.
  `Share.tsx`: what Android's Share menu hands over (`share_target`; iPhones don't offer it to web apps).
  `calls.ts`, `CallView.tsx`: calls between two people. `Camera.tsx`: photo, video, gallery (web pages can't list the phone's pictures).
- `web/dev`: emulators, seed, tests, static server.


- `android/`: the Android app: a WebView with the live web app, plus siren, call ringing (`Sound.kt`, as an alarm: heard on silent), speaker
  button and notifications while closed. `web/src/native.ts` is the bridge; installed apps keep their old one, so only add to it, optional.
  `sainitalk.jks` and `keystore.properties` are the owner's signing key, not in git. Build: `./gradlew assembleRelease`; raise `versionCode`.
  The debug version uses the emulators and `TestPush`; test: `web/dev/android.test.mjs`.

## Data
- `members/{uid}` name, status (waiting/approved/blocked), role, groups. `private/{uid}` email, tokens, muted, reads.
- `groups/{group}/messages/{id}` from, name, type, text, ts, updatedAt, starred, starredBy, deleted, hasMedia, media, mediaGone, reply.
- `calls/{id}` from, to, state, open, offer, answer; deleted after a day. `system/storage` bytes. `system/pictures`: small pictures of people (1 MB limit). Files: `media/{group}/{uid}/{message}/file.*` and `thumb.jpg`.
- `groups/{id}` name, order, photo, deleted, purged: admins create, rename, delete (`web/src/groups.ts`). The first five are written by the first
  admin's app. Deleting sets `deleted`; `purgeGroup` on the server takes everyone out, then removes files and messages. The document stays.
- Limits are repeated: `model.ts`, `firestore.rules`, `storage.rules`, `functions/cleanup.js`. Change all.

## Rules to keep
- Every message write sets `updatedAt`; devices listen from the newest one they have. The server's 30-day delete is not announced:
  devices keep their copy on purpose. Files removed early are announced by `mediaGone` + `updatedAt`.
- Nothing about messages in a group's document: list preview and unread count come from IndexedDB. No typing indicator, presence, or timed writes.
- Read marks are the message's own time, never compared with pending server times (that once caused a write loop and a bill).
- Never update a document this device hasn't read yet: Firestore then reports it as missing for good.
- Only the server deletes files, through `removeFiles`, which also lowers the counter. There is no delete trigger, so nothing is
  subtracted twice. `trim` recounts the bucket before deleting anything; the counter alone never deletes.
- `trim` takes unstarred files first, then the oldest starred ones (the user's decision). The 30-day delete never takes starred ones.
- Clean-up deletes with `lastUpdateTime`, so a star added meanwhile wins.
- Uploads are refused in `storage.rules` past 4.9 GB (a burst before `trim` has run). Client code must not list or replace files.
- Bucket soft delete must be off (it keeps deleted files for 7 days, counted as stored). `fixBucket` does it at each clean-up.
- `sirenState` is public: the phone's push token is the proof. Android gets the siren as a data push with high priority.
- One scheduled job only: three are free per billing account, and Soulmate has one.

- Calls are one-to-one only (the user's decision). Everything of a call is in its one document: a second listener opened while answering
  sometimes got nothing. Relay logins: function `callServers`, secrets CF_TURN_KEY_ID / CF_TURN_API_TOKEN (same Cloudflare key as
  Soulmate, set by the user; never print them). A siren is such a document with `siren: true` and no offer; a closed app can only show its notification. Only the Android app sounds it while closed.

## Traps
- iOS 26: `innerHeight` shrinks with the keyboard; compare `visualViewport.height` with `documentElement.clientHeight`.
- iPhone Home Screen: heights and insets differ by iOS version and by when the icon was added (WebKit bugs 313800, 316008), and the
  simulator doesn't show all cases. Never use `100vh` there; see `.home-screen` in `style.css` and `fit` in `main.tsx`.
- iOS 26 blurs the page near the clock. Pages can't stop it (a pinned solid bar didn't help), so the bars keep clear of it: `--top`.
- Icons are kept on devices: a new picture needs new file names (`dev/icons.swift`).
- Safari has no `overflow-anchor`. iPhones play a call notification's sound once and can't ring a closed web app. On iPhone notifications need the Home Screen app and every push must show something.
- firebase-tools 14.0 can't run these functions in the emulator, and 15 needs Java 21: `dev/emulators.sh` uses 14.27.
- Node here is x64 on Apple silicon: start Chrome with `dev/chrome.sh`.
- `firebase.json` pins the database location; without it newer tools create the database in nam5.
- The tests wipe the emulators. The emulators don't check indexes (`firestore.indexes.json`) or bucket settings.
