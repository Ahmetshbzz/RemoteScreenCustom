#!/bin/bash
# Exercise the installer's file handling and LaunchAgent output in isolation.
set -euo pipefail
cd "$(dirname "$0")/../.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
HOME_DIR="$tmp"
SUPPORT="$tmp/Remote Screen"
AGENTS="$tmp"
APP="$tmp/Remote Screen.app"
PANEL_PORT=8791
mkdir "$SUPPORT"
log() { :; }
unset RS_DISPLAY_MODE RS_TURN_FILE
# Source definitions only, never run the machine-wide installation.
sed -n '/^DISPLAY_MODE=/p; /^prepare_turn() {/,/^}/p; /^write_plist() {/,/^}/p; /^named_tunnel_ready() {/,/^}/p; /^install_agents() {/,/^}/p' setup.sh > "$tmp/functions.sh"
source "$tmp/functions.sh"
prepare_turn
test ! -e "$SUPPORT/turn.secret"
printf 'exampleID\nexample-token\n' > "$tmp/input"
RS_TURN_FILE="$tmp/input" prepare_turn
cmp "$tmp/input" "$SUPPORT/turn.secret"
test "$(stat -f %Lp "$SUPPORT/turn.secret")" = 600
printf 'bad\n' > "$tmp/input"
if RS_TURN_FILE="$tmp/input" prepare_turn; then exit 1; fi
prepare_turn
printf 'https://example.invalid\n' > "$SUPPORT/origin"
install_agents
plist="$AGENTS/local.remotescreencustom.panel.plist"
plutil -lint "$plist"
test "$(plutil -extract EnvironmentVariables.RS_RTC_ONLY raw "$plist")" = 1
test "$(plutil -extract EnvironmentVariables.RS_DISPLAY_MODE raw "$plist")" = 2048x1280
DISPLAY_MODE=keep install_agents
test "$(plutil -extract EnvironmentVariables.RS_DISPLAY_MODE raw "$plist")" = keep
swiftc -O realtime/service/DisplayMode.swift realtime/service/DisplayTool.swift -o "$tmp/display-mode"
before=$("$tmp/display-mode" keep)
[[ "$before" =~ ^[0-9]+x[0-9]+$ ]]
if "$tmp/display-mode" invalid; then exit 1; fi
test "$("$tmp/display-mode" keep)" = "$before"
swift realtime/service/FirstLogin.swift --check
echo "PASS fresh install defaults"
