#!/bin/sh
# LaunchAgent runs serially; persistent counters survive its short invocations.
# An external outage must never restart a healthy local panel.
set -eu
umask 077
UID_NUM=$(id -u)
DIR="$HOME/Library/Application Support/RemoteScreenCustom"
LOG="$DIR/watchdog.log"
STATE="$DIR/watchdog.state"
note() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >> "$LOG"; }
healthy() { case "$1" in 200|401|403) return 0;; *) return 1;; esac; }
probe() { curl -s -o /dev/null -w '%{http_code}' --max-time "$1" "$2" || true; }
# Never source the state file. Treat missing/corrupt state as a clean start.
panel_fail=0; tunnel_fail=0; panel_at=0; tunnel_at=0
if [ -f "$STATE" ] && grep -Eq '^[0-3] [0-3] (0|[1-9][0-9]{0,9}) (0|[1-9][0-9]{0,9})$' "$STATE"; then
  read -r panel_fail tunnel_fail panel_at tunnel_at < "$STATE" || {
    panel_fail=0; tunnel_fail=0; panel_at=0; tunnel_at=0
  }
fi
now=$(date +%s)
# Wall-clock rollback must not suppress all subsequent recovery.
[ "$panel_at" -le "$now" ] || panel_at=0
[ "$tunnel_at" -le "$now" ] || tunnel_at=0
save() {
  printf '%s %s %s %s\n' "$panel_fail" "$tunnel_fail" "$panel_at" "$tunnel_at" > "$STATE.tmp"
  mv -f "$STATE.tmp" "$STATE"
}
restart() {
  if launchctl kickstart "$@"; then note "launchd recovery requested: $*"
  else note "launchd recovery failed: $*"; fi
}
PANEL_PORT=8791
PLIST="$HOME/Library/LaunchAgents/local.remotescreencustom.panel.plist"
if [ -f "$PLIST" ] && command -v plutil >/dev/null 2>&1; then
  parsed_port=$(plutil -extract EnvironmentVariables.RS_PORT raw "$PLIST" 2>/dev/null || true)
  if printf '%s' "$parsed_port" | grep -Eq '^[1-9][0-9]{3,4}$'; then PANEL_PORT="$parsed_port"; fi
fi
local_code=$(probe 3 "http://127.0.0.1:${PANEL_PORT}/")
if ! healthy "$local_code"; then
  [ "$panel_fail" -ge 3 ] || panel_fail=$((panel_fail + 1))
  tunnel_fail=0 # origin is unhealthy; public response can't identify a tunnel problem
  if [ "$panel_fail" -ge 3 ] && [ $((now-panel_at)) -ge 120 ]; then
    panel_at=$now; panel_fail=0; save
    note "local panel failed 3 consecutive probes (HTTP ${local_code:-000})"
    restart -k "gui/$UID_NUM/local.remotescreencustom.panel"
  fi
else
  panel_fail=0
  PUBLIC_URL=""
  if [ -f "$DIR/public-url" ]; then
    PUBLIC_URL=$(tr -d '[:space:]' < "$DIR/public-url")
  fi
  public_code=""
  if [ -n "$PUBLIC_URL" ]; then public_code=$(probe 8 "$PUBLIC_URL"); fi
  tunnel_job="gui/$UID_NUM/local.remotescreencustom.tunnel"
  if launchctl print "$tunnel_job" 2>/dev/null | grep -Eq '^[[:space:]]*state = running[[:space:]]*$'; then
    running=true
  else
    running=false
  fi
  # A reachable tunnel takes precedence over a stale launchctl snapshot.
  if healthy "$public_code" || { [ -z "$PUBLIC_URL" ] && [ "$running" = true ]; }; then
    tunnel_fail=0
  else
    [ "$tunnel_fail" -ge 3 ] || tunnel_fail=$((tunnel_fail + 1))
    if [ "$tunnel_fail" -ge 3 ] && [ $((now-tunnel_at)) -ge 120 ]; then
      tunnel_at=$now; tunnel_fail=0; save
      note "external access failed 3 consecutive probes; local panel responding (HTTP ${public_code:-000})"
      if [ "$running" = true ]; then restart -k "$tunnel_job"
      else restart "$tunnel_job"; fi
    fi
  fi
fi
save
if [ -f "$LOG" ] && [ "$(wc -l < "$LOG")" -gt 400 ]; then
  tail -n 200 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
fi
