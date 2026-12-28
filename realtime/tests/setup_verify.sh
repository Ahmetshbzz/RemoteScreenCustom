#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export HOME="$tmp"
unset RS_DISPLAY_MODE
source ./setup.sh
mkdir -p "$SUPPORT"
launchctl() { printf 'state = %s\npid = %s\n' "$state" "$fixture_pid"; }
plutil() { echo 2; }
sleep() { :; }
notifyutil() {
  test "$4" = "local.remotescreencustom.permissions.42" || return 1
  if [ -n "$reply" ]; then echo "$reply" >> "$SUPPORT/panel.log"; fi
}
state=waiting
fixture_pid=42
if running_pid tunnel; then exit 1; fi
state=running
test "$(running_pid panel)" = 42
success='[permissions] pid=42 screen=true access=true'
echo "$success" > "$SUPPORT/panel.log"
for reply in '' '[permissions] pid=41 screen=true access=true' '[permissions] pid=42 screen=false access=true' '[permissions] pid=42 screen=true access=false'; do
  if panel_permissions_ready; then exit 1; fi
done
reply="$success"
panel_permissions_ready
swift() { echo "$fixture"; }
fixture='2048x1280 2048x1280 60.0'
verify_display
test "${#warnings[@]}" -eq 1
fixture='2048x1280 1024x640 60.0'
verify_display
test "${#warnings[@]}" -eq 1
fixture='1920x1200 960x600 60.0'
verify_display
test "${#warnings[@]}" -eq 2
DISPLAY_MODE=keep verify_display
test "${#warnings[@]}" -eq 2
echo "PASS inactive agent, stale and denied permissions, Retina vs 1x and keep"
