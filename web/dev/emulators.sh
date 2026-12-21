#!/bin/sh
# The whole of Firebase on this computer, with made-up data. The real project is never touched.
# Its own copy of the Firebase tools: 14.0 cannot run these functions, and 15 needs a newer Java.
J="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
/usr/libexec/java_home >/dev/null 2>&1 || { [ -d "$J" ] && export JAVA_HOME="$J" PATH="$J/bin:$PATH"; }
cd "$(dirname "$0")/../.." && exec npx -y firebase-tools@14.27.0 emulators:start --project demo-saini-talk --only auth,firestore,storage,functions
