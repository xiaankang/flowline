#!/bin/bash
# Copy from the actual disk image into a disposable Applications directory.
set -euo pipefail
image="${1:?expected Flowline DMG}"
work="$(mktemp -d)"
trap 'if mount | grep -Fq " on $work/volume "; then hdiutil detach "$work/volume"; fi; rm -rf "$work/Applications"; rmdir "$work/volume" "$work" 2>/dev/null || true' EXIT
mkdir "$work/volume" "$work/Applications"
hdiutil verify "$image"
hdiutil attach -readonly -nobrowse -mountpoint "$work/volume" "$image"
ditto "$work/volume/Flowline.app" "$work/Applications/Flowline.app"
hdiutil detach "$work/volume"
app="$work/Applications/Flowline.app"
codesign --verify --deep --strict --verbose=1 "$app"
binary="$app/Contents/MacOS/Flowline"
test "$(lipo -archs "$binary")" = "$(uname -m)"
node desktop/test/installed.mjs "$binary"
