#!/bin/zsh
# Runs the iPhone app's UI tests (ios/ThreadbearUITests: real taps and scrolls
# on the sample threads) in a simulator of this checkout's own on Tinker Desk,
# never on this Mac. Waits its turn there, as every heavy job does.
#
#   ios/scripts/ui-tests.sh [test]     all of them, or one, as Suite/test
set -euo pipefail

if [[ "${1:-}" == --here ]]; then
  # On Tinker Desk, from this script's copy there.
  ROOT=$2 ONLY=$3
  cd "$ROOT/src/ios"
  SIM=$(SIM_NAME=$4 scripts/sim.sh)
  trap 'xcrun simctl shutdown "$SIM" 2>/dev/null || true' EXIT
  rm -rf "$ROOT/result.xcresult"
  ok=0
  ../scripts/one-build.sh xcodebuild -project Threadbear.xcodeproj -scheme Threadbear -configuration Debug -destination "id=$SIM" \
    -derivedDataPath "$ROOT/dd" -resultBundlePath "$ROOT/result.xcresult" -only-testing:"$ONLY" -parallel-testing-enabled NO test >"$ROOT/log" 2>&1 || ok=$?
  grep -iE "error:|Test Case .*(passed|failed)|\*\* TEST" "$ROOT/log" || tail -40 "$ROOT/log"
  exit $ok
fi

cd "$(dirname "$0")/../.."
HOST=${THREADBEAR_STORIES_IOS_HOST:-tinker-desk}
NAME="ui-tests-$(basename "$PWD")"
ROOT=/Volumes/TinkerSSD/threadbear-stories/$NAME
ssh "$HOST" "mkdir -p '$ROOT/src/scripts'"
rsync -az --delete --exclude .build --exclude xcuserdata ios shared "$HOST:$ROOT/src/"
rsync -az scripts/one-build.sh "$HOST:$ROOT/src/scripts/"
ssh -o ServerAliveInterval=30 "$HOST" "\$HOME/.local/bin/heavy /bin/zsh '$ROOT/src/ios/scripts/ui-tests.sh' --here '$ROOT' 'ThreadbearUITests${1:+/$1}' 'Threadbear Stories $NAME'"
