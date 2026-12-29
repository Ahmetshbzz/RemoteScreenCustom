#!/bin/bash
# Exercise the installer's file handling and LaunchAgent output in isolation.
set -euo pipefail
cd "$(dirname "$0")/../.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export HOME="$tmp"
unset RS_TUNNEL_TOKEN_FILE RS_DISPLAY_MODE RS_TURN_FILE RS_MAC_PASSWORD RS_PANEL_PASSWORD RS_PUBLIC_HOST
source ./setup.sh
mkdir -p "$SUPPORT" "$AGENTS" "$tmp/bin"
export PATH="$tmp/bin:$PATH"
touch "$tmp/bin/cloudflared"
chmod +x "$tmp/bin/cloudflared"
log() { :; }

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
has_ice_server "$plist"
cp "$plist" "$tmp/invalid-ice.plist"
for invalid in '[]' 'bad json' '[{"urls":["stun:example.invalid:65536"]}]' '[{"urls":[]}]' '[{"urls":["stun:"]}]' '[{"urls":["https://example.invalid"]}]'; do
  plutil -replace EnvironmentVariables.RS_ICE -string "$invalid" "$tmp/invalid-ice.plist"
  if has_ice_server "$tmp/invalid-ice.plist"; then exit 1; fi
done
plutil -replace EnvironmentVariables.RS_ICE -string '[{"urls":["turns:relay.example:443?transport=tcp"]}]' "$tmp/invalid-ice.plist"
has_ice_server "$tmp/invalid-ice.plist"
test "$(plutil -extract EnvironmentVariables.RS_RTC_ONLY raw "$plist")" = 1
test "$(plutil -extract EnvironmentVariables.RS_DISPLAY_MODE raw "$plist")" = 2048x1280
test "$(plutil -extract RunAtLoad raw "$plist")" = true
test "$(plutil -extract KeepAlive raw "$plist")" = true
test "$(plutil -extract ProgramArguments.0 raw "$plist")" = "$APP/Contents/MacOS/Panel"
DISPLAY_MODE=keep install_agents
test "$(plutil -extract EnvironmentVariables.RS_DISPLAY_MODE raw "$plist")" = keep
# Optional failures must stop that installer but allow the panel to start.
broken_feature() { false; touch "$tmp/wrong"; }
optional_install broken broken_feature
optional_install early-exit exit 12
test ! -e "$tmp/wrong"
test "${#warnings[@]}" = 2

write_auth preflight
test ! -e "$SUPPORT/panel-password" && test ! -e "$SUPPORT/auth.secret"
write_auth
write_auth verify
# Simulate interruption between publishing a password and its verifier.
(
  SUPPORT="$tmp/partial"
  mkdir -m 700 "$SUPPORT"
  cp "$tmp/Library/Application Support/RemoteScreenCustom/panel-password" "$SUPPORT/panel-password"
  cp "$SUPPORT/panel-password" "$tmp/recorded"
  write_auth preflight
  test ! -e "$SUPPORT/auth.secret"
  if write_auth verify; then exit 1; fi
  write_auth
  cmp "$tmp/recorded" "$SUPPORT/panel-password"
  write_auth verify
  cp "$SUPPORT/auth.secret" "$tmp/recovered"
  printf 'different\n' > "$SUPPORT/panel-password"
  if write_auth preflight || write_auth verify || write_auth; then exit 1; fi
  cmp "$tmp/recovered" "$SUPPORT/auth.secret"
  rm "$SUPPORT/panel-password"
  write_auth
  test ! -e "$SUPPORT/panel-password"
  cmp "$tmp/recovered" "$SUPPORT/auth.secret"
  ln -s "$tmp/recorded" "$SUPPORT/panel-password"
  if write_auth preflight; then exit 1; fi
  echo 'PASS interrupted setup, mismatch detection and verifier-only upgrade'
)
test "$(stat -f %Lp "$SUPPORT/panel-password")" = 600
test "$(stat -f %Lp "$SUPPORT/auth.secret")" = 600
test "$(stat -f %z "$SUPPORT/auth.secret")" = 64
cp "$SUPPORT/auth.secret" "$tmp/original"
touch "$SUPPORT/auth.secret.device.secret"
write_auth
cmp "$tmp/original" "$SUPPORT/auth.secret"
test -f "$SUPPORT/auth.secret.device.secret"
if PANEL_PASSWORD=$(printf '%0257d' 0) write_auth; then exit 1; fi
cmp "$tmp/original" "$SUPPORT/auth.secret"
PANEL_PASSWORD="örnek-parola" write_auth
test ! -f "$SUPPORT/auth.secret.device.secret"
test "$(cat "$SUPPORT/panel-password")" = "örnek-parola"

# Launchd and Cloudflare stay isolated. Exercise the real quick-tunnel setup.
cp realtime/service/watchdog.sh "$SUPPORT"
launchctl() {
  echo "$*" >> "$tmp/launches"
  if [[ "$1" = bootstrap && "$3" = *.tunnel.plist ]]; then
    printf '2026-01-01T00:00:00Z INF |  https://sample-one.trycloudflare.com     |\n' > "$SUPPORT/tunnel.log"
  fi
}
prepare_origin
install_agents
start_services
test "$(plutil -extract EnvironmentVariables.RS_ORIGIN raw "$plist")" = https://sample-one.trycloudflare.com
test "$(grep -c '^bootstrap ' "$tmp/launches")" = 3
if grep -q kickstart "$tmp/launches"; then exit 1; fi
mkdir -p "$HOME/.cloudflared"
touch "$HOME/.cloudflared/cert.pem" "$HOME/.cloudflared/fixture.json"
PUBLIC_HOST=example.invalid
touch "$HOME/.cloudflared/other.json"
if check_tunnel_inputs; then exit 1; fi
rm "$HOME/.cloudflared/other.json"
if PUBLIC_HOST='bad host' check_tunnel_inputs; then exit 1; fi
if RS_TUNNEL_TOKEN_FILE="$tmp/missing" check_tunnel_inputs; then exit 1; fi
if RS_TUNNEL_TOKEN_FILE="$tmp" check_tunnel_inputs; then exit 1; fi
test ! -e "$SUPPORT/tunnel.token"
prepare_origin
install_agents
test "$(plutil -extract EnvironmentVariables.RS_ORIGIN raw "$plist")" = https://example.invalid
test "$(plutil -extract ProgramArguments.3 raw "$AGENTS/local.remotescreencustom.tunnel.plist")" = --config
# A token-managed tunnel must work without cert.pem and survive a reinstall.
rm "$HOME/.cloudflared/cert.pem" "$SUPPORT/turn.secret"
printf 'fixture-token' > "$tmp/token"
printf 'ingress: []\n' > "$SUPPORT/config.yml"
printf 'https://existing.example.invalid\n' > "$SUPPORT/public-url"
RS_TUNNEL_TOKEN_FILE="$tmp/token" prepare_origin
install_agents
tunnel="$AGENTS/local.remotescreencustom.tunnel.plist"
test "$(plutil -extract ProgramArguments.6 raw "$tunnel")" = --token-file
test "$(plutil -extract ProgramArguments.7 raw "$tunnel")" = "$SUPPORT/tunnel.token"
test "$(stat -f %Lp "$SUPPORT/tunnel.token")" = 600
test "$(cat "$SUPPORT/config.yml")" = 'ingress: []'
test "$(plutil -extract EnvironmentVariables.RS_ORIGIN raw "$plist")" = https://existing.example.invalid
test "$(plutil -extract EnvironmentVariables.RS_RTC_ONLY raw "$plist")" = 0
printf different > "$tmp/conflict"
if RS_TUNNEL_TOKEN_FILE="$tmp/conflict" prepare_origin; then exit 1; fi
cmp "$SUPPORT/tunnel.token" "$tmp/token"
(
  launchctl() {
    if [ "$1" = print ]; then printf 'state = running\n%s\n' "$SUPPORT/tunnel.token"; return; fi
    echo "$*" >> "$tmp/token-launches"
  }
  start_services
  if grep -q remotescreencustom.tunnel "$tmp/token-launches"; then exit 1; fi
)
(
  failures=0
  sleep() { :; }
  launchctl() {
    if [ "$1" = bootstrap ]; then
      failures=$((failures+1))
      test "$failures" -eq 2
    fi
  }
  load_agent local.remotescreencustom.panel
  test "$failures" = 2
)
# Reject a stale shell and missing or truncated assets, even with a matching tag.
(
  sleep() { :; }
  js=$(printf 'new script' | shasum -a 256 | awk '{print $1}')
  css=$(printf 'new style' | shasum -a 256 | awk '{print $1}')
  curl() {
    case "${!#}" in
      */app.js\?v=*) printf '%s' "$script" ;;
      */style.css\?v=*) printf '%s' "$style" ;;
      *) printf '%s' "$html" ;;
    esac
  }
  probe_assets() { wait_for_panel http://example.invalid "$js" "$css" 1; }
  script='new script'
  style='new style'
  html='<script src="/app.js?v=old"></script>'
  if probe_assets; then exit 1; fi
  html="<script src=\"/app.js?v=$js\"></script><link href=\"/style.css?v=$css\">"
  probe_assets
  if script='stale' probe_assets; then exit 1; fi
  if style='' probe_assets; then exit 1; fi
  # Run a verification from a checkout without target/panel.js.
  ROOT="$tmp/clean"
  verify_display() { :; }
  panel_permissions_ready() { :; }
  health_check
  curl() { return 22; }
  if probe_assets; then exit 1; fi
  if health_check; then exit 1; fi
  echo "PASS asset verification, clean checkout and HTTP errors"
)
swiftc -O realtime/service/DisplayMode.swift realtime/service/DisplayTool.swift -o "$tmp/display-mode"
before=$("$tmp/display-mode" keep)
[[ "$before" =~ ^[0-9]+x[0-9]+$ ]]
if "$tmp/display-mode" invalid; then exit 1; fi
test "$("$tmp/display-mode" keep)" = "$before"
swift realtime/service/FirstLogin.swift --check
echo "PASS fresh install defaults"

# A missing optional component must never produce a successful installation.
warnings=()
finish_setup > "$tmp/result"
grep -q 'Remote Screen verified' "$tmp/result"
warnings=("Antigravity CLI" "OpenCode")
status=0
finish_setup > "$tmp/result" 2>&1 || status=$?
test "$status" = 2
grep -q 'INCOMPLETE: OpenCode' "$tmp/result"
if grep -q 'Remote Screen verified' "$tmp/result"; then exit 1; fi
if main --invalid; then exit 1; fi
echo "PASS incomplete installation fails without a success banner"
