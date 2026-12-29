#!/bin/sh
# LaunchAgent runs serially; persistent counters survive its short invocations.
# An external outage must never restart a healthy local panel.
set -eu
umask 077
UID_NUM=$(id -u)
DIR="$HOME/Library/Application Support/RemoteScreenCustom"
# Only accept the URL in cloudflared's boxed startup banner, never request logs.
quick_url() {
  [ -f "$DIR/tunnel.log" ] || return 0
  tail -n 300 "$DIR/tunnel.log" | awk '
    / INF +\| +https:\/\/[a-z0-9-]+\.trycloudflare\.com +\| *$/ {
      if ($2 == "INF" && $3 == "|" && NF == 5) latest=$4
    }
    END { if (latest) print latest }'
}
if [ "${1:-}" = --quick-url ]; then quick_url; exit 0; fi

LOG="$DIR/watchdog.log"
STATE="$DIR/watchdog.state"
note() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >> "$LOG"; }
healthy() { case "$1" in 200|401|403) return 0;; *) return 1;; esac; }
probe() { curl --disable -s -o /dev/null -w '%{http_code}' --max-time "$1" "$2" || true; }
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
# A quick tunnel gets a new hostname on each launch. The server checks the
# exact Host and Origin, so changing public-url alone would leave it at 403.
sync_quick_origin() {
  tunnel_plist="$HOME/Library/LaunchAgents/local.remotescreencustom.tunnel.plist"
  [ -f "$tunnel_plist" ] && [ -f "$PLIST" ] || return 0
  [ "$(plutil -extract ProgramArguments.3 raw "$tunnel_plist" 2>/dev/null || true)" = --url ] || return 0
  latest=$(quick_url)
  [ -n "$latest" ] || return 0
  previous=$(cat "$DIR/public-url" 2>/dev/null || true)
  [ "$latest" != "$previous" ] || return 0
  job="gui/$UID_NUM/local.remotescreencustom.panel"
  temp=$(mktemp "$PLIST.XXXXXX")
  cp "$PLIST" "$temp"
  plutil -replace EnvironmentVariables.RS_ORIGIN -string "$latest" "$temp"
  mv -f "$temp" "$PLIST"
  launchctl bootout "$job" >/dev/null 2>&1 || true
  # If bootstrap fails, leave public-url untouched so the next tick retries.
  launchctl bootstrap "gui/$UID_NUM" "$PLIST"
  for file in origin public-url; do
    printf '%s\n' "$latest" > "$DIR/$file.tmp"
    mv -f "$DIR/$file.tmp" "$DIR/$file"
  done
  note "Temporary tunnel changed, reloaded the panel origin"
  panel_fail=0; tunnel_fail=0; save
  exit 0
}
sync_quick_origin
local_url="http://127.0.0.1:${PANEL_PORT}/"
# Never let a proxy, curlrc, or a stale last probe restart a live session.
local_code=$(curl --disable --noproxy '*' -s -o /dev/null -w '%{http_code}' --max-time 3 "$local_url" || true)
if ! healthy "$local_code"; then
  [ "$panel_fail" -ge 3 ] || panel_fail=$((panel_fail + 1))
  tunnel_fail=0 # origin is unhealthy; public response can't identify a tunnel problem
  if [ "$panel_fail" -ge 3 ] && [ $((now-panel_at)) -ge 120 ]; then
    # Record only transport timings, never headers, cookies or response data.
    recheck=$(curl --disable --noproxy '*' --connect-timeout 1 --max-time 3 -s -o /dev/null \
      -w '%{http_code} connect=%{time_connect} first_byte=%{time_starttransfer}' "$local_url" || true)
    panel_fail=0
    if healthy "${recheck%% *}"; then
      note "local panel recovered on final check ($recheck); keeping connections"
    else
      panel_at=$now; save
      note "local panel failed 3 consecutive probes and final check ($recheck)"
      restart -k "gui/$UID_NUM/local.remotescreencustom.panel"
    fi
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
