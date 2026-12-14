#!/bin/bash
# Copy from the actual disk images into disposable application directories.
set -euo pipefail
if [[ "$#" -lt 1 || "$#" -gt 2 || ( "$#" = 2 && -z "${2:-}" ) ]]; then
  echo 'Usage: bash desktop/test/mac-install.sh <new dmg> [1.4.0 dmg]' >&2
  exit 2
fi
image="${1:?expected Flowline DMG}"
previous="${2:-}"
work="$(mktemp -d)"
mounted=0
cleanup() {
  if [[ "$mounted" = 1 ]]; then hdiutil detach "$work/volume"; fi
  rm -rf "$work/Applications" "$work/Previous"
  rmdir "$work/volume" "$work" 2>/dev/null || true
}
trap cleanup EXIT
mkdir "$work/volume"

install_image() {
  local dmg="$1" destination="$2" app="$2/Flowline.app"
  mkdir "$destination"
  hdiutil verify "$dmg"
  hdiutil attach -readonly -nobrowse -mountpoint "$work/volume" "$dmg"
  mounted=1
  ditto "$work/volume/Flowline.app" "$app"
  hdiutil detach "$work/volume"
  mounted=0
  codesign --verify --deep --strict --verbose=1 "$app"
  test "$(lipo -archs "$app/Contents/MacOS/Flowline")" = "$(uname -m)"
}

install_image "$image" "$work/Applications"
binary="$work/Applications/Flowline.app/Contents/MacOS/Flowline"
node desktop/test/installed.mjs "$binary"
if [[ -n "$previous" ]]; then
  install_image "$previous" "$work/Previous"
  node desktop/test/installed.mjs "$binary" "$work/Previous/Flowline.app/Contents/MacOS/Flowline"
fi
