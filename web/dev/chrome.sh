#!/bin/sh
# An Intel node on an Apple-silicon Mac would start Chrome translated, 50 times slower.
C="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
arch -arm64 true 2>/dev/null && exec arch -arm64 "$C" "$@"
exec "$C" "$@"
