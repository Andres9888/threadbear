#!/usr/bin/env bash
# The Windows or Linux app, built from the checkout this is run in and packed
# for a release: pack-release.sh <windows|linux> <archive name> <folder>.
# Run by .github/workflows/desktop-release.yml, from main's own copy of this
# script; the checkout is the release's. The archive holds the two programs
# and nothing else, as scripts/app-download.mjs expects.
set -euo pipefail
system="$1" archive="$2" out="$3"
tools="$(cd "$(dirname "$0")" && pwd)"
node "$tools/pinned-cargo.mjs" build --locked --release --manifest-path desktop/Cargo.toml -p threadbear-gpui

exe=""
[ "$system" = windows ] && exe=.exe
programs=("threadbear-gpui$exe" "threadbear-web-helper$exe")
mkdir -p "$out/app"
for p in "${programs[@]}"; do cp "desktop/target/release/$p" "$out/app/"; done

if [ "$system" = windows ]; then
  # Nothing a new PC doesn't have: the C++ runtime is built in (crt-static).
  for p in "${programs[@]}"; do
    if grep -aqiE 'vcruntime140(_1)?\.dll|msvcp140\.dll' "$out/app/$p"; then
      echo "$p needs Microsoft's C++ runtime, which a new PC doesn't have." >&2
      exit 1
    fi
  done
  (cd "$out/app" && /c/Windows/System32/tar.exe -a -c -f "../$archive" "${programs[@]}")
else
  strip "$out/app/${programs[0]}" "$out/app/${programs[1]}"
  tar -C "$out/app" --owner=0 --group=0 -czf "$out/$archive" "${programs[@]}"
fi
sha="$(sha256sum "$out/$archive" | cut -d' ' -f1)"
sha="${sha#\\}"
echo "$system=$sha" >> "${GITHUB_OUTPUT:-/dev/stdout}"
echo "$archive: $sha, $(wc -c < "$out/$archive") bytes"
