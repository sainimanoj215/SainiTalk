# Saini Talk

The family's own group chat: five fixed groups (Kiyansh, Kunal, Samrat, Gurvikaa, Home) in an app that installs from the
browser on iPhone, Android, Mac and Windows. Built on Firebase, meant to stay within the free allowance.

- Text, emoji, photos, videos, voice notes and files (up to 50 MB each); reply, star, delete your own message.
- New people create an account and wait until the admin approves them and picks their groups.
- History is kept on each device, so messages are downloaded once. Works offline; what you send offline goes out later.
- After 30 days the server deletes messages and files, except starred ones. A star by anyone keeps it for everyone.
- Above 4.8 GB of files, the oldest unstarred ones go early. If that isn't enough, the oldest starred files go too
  (the message itself stays, without its file).
- Text you already received stays on your device after the server deletes it, until you sign out. Photos you have opened
  mostly stay too (the last 600); videos, voice notes and files do not.

## Try it on this computer
Needs Chrome, Node 20+ and Java 11+ (Android Studio's own Java is found by itself). Never touches the real project.

    cd web && npm install && npm --prefix ../functions install
    npm run emulators          # leave running
    npm run seed               # made-up family; prints who can sign in
    npm run dev                # leave running; http://localhost:5190
    npm test                   # rules, clean-up, chatting (clears the made-up data; seed again after)
    npm run test:installed     # built app: offline, updates, notifications

For Safari in the iOS Simulator: `npx vite build --mode development --outDir dist-test`, then `node dev/serve.mjs`.

## Going online
Project: `saini-talk` (separate from Soulmate). Database in `us-central1`, created. Still to do, in this order.

In the [Firebase console](https://console.firebase.google.com/project/saini-talk/overview), by the owner:
1. **Upgrade**: bottom left, Upgrade > Blaze, pick the billing account. Set a budget alert of $1 when it offers one.
   (An alert only sends an e-mail; it doesn't stop anything.)
2. **Storage**: Build > Storage > Get started. Location **us-central1**, production mode. It can't be changed later, and only
   us-central1, us-west1 and us-east1 have the free 5 GB.
3. **Sign-in**: Build > Authentication > Get started > Email/Password > Enable (leave "Email link" off).
4. **Notifications**: Project settings > Cloud Messaging > Web Push certificates > Generate key pair. Copy the public key into
   `web/.env.production.local` after `VITE_FB_VAPID_KEY=`.

Then, on this computer:

    cd web && npm run build && cd ..
    firebase deploy

It asks to let the storage rules read the database: answer yes. The first deploy of functions may fail while Google sets things
up; wait a few minutes and repeat. It also asks how long to keep old build images: 1 day is fine.

Last, make yourself admin: open https://saini-talk.web.app, create your account, then in the console under Firestore > `members`
> your entry set `status` to `approved` and `role` to `admin`. Back in the app, tap "Join all five groups". From then on, approve people in the app: Settings > Members.

Check after the first clean-up (within 6 hours): Functions > cleanUp > Logs says "soft delete and versioning are now off".

## What stays free
Per month: 5 GB stored, 100 GB downloaded, 5,000 uploads, 50,000 downloads. Per day: 50,000 reads and 20,000 writes in the database.
Firebase's price page counts these per project, but Google Cloud's free-tier page says monthly limits are per **billing
account**. So files of another project in a US region may share the same 5 GB. Nothing here can see or limit those.
