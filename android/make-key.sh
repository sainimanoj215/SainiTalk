#!/bin/sh
# Run once by the owner. Makes the key that signs the app: sainitalk.jks and keystore.properties, both kept out of git.
# KEEP A COPY OF BOTH somewhere safe: without them the installed app can't be updated.
cd "$(dirname "$0")" || exit 1
[ -e sainitalk.jks ] || [ -e keystore.properties ] && { echo "There is already a key here. Nothing was changed."; exit 1; }
J="/Applications/Android Studio.app/Contents/jbr/Contents/Home/bin/keytool"
umask 077
P=$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 32)
export P
"$J" -genkeypair -keystore sainitalk.jks -alias sainitalk -keyalg RSA -keysize 3072 -validity 20000 -dname "CN=Saini Talk" -storepass:env P -keypass:env P >/dev/null 2>&1 && printf 'password=%s\n' "$P" > keystore.properties && echo "Done. Keep a copy of android/sainitalk.jks and android/keystore.properties somewhere safe."
