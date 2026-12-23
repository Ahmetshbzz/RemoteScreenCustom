#!/bin/sh
# Restart the panel or tunnel if either one stops answering.
# A healthy public 200 is left alone so an active phone session is not dropped.
set -eu
UID_NUM=$(id -u)
DIR="$HOME/Library/Application Support/RemoteScreenCustom"
LOG="$DIR/watchdog.log"
note() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >> "$LOG"; }

local_code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 http://127.0.0.1:8791/ || true)
if [ "$local_code" = "000" ] || [ -z "$local_code" ]; then
  note "panel not listening, restarting"
  launchctl kickstart -k "gui/$UID_NUM/local.remotescreencustom.panel" || true
  sleep 2
fi

if ! pgrep -x cloudflared >/dev/null 2>&1; then
  note "tunnel process missing, starting"
  launchctl kickstart "gui/$UID_NUM/local.remotescreencustom.tunnel" || true
  sleep 2
fi

PUBLIC_URL=""
if [ -f "$DIR/public-url" ]; then
  PUBLIC_URL=$(tr -d '[:space:]' < "$DIR/public-url")
fi
if [ -n "$PUBLIC_URL" ]; then
  public_code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 "$PUBLIC_URL" || true)
  case "$public_code" in
    200|401|403) ;;
    *)
      note "public ${public_code:-000}, restarting tunnel"
      launchctl kickstart -k "gui/$UID_NUM/local.remotescreencustom.tunnel" || true
      ;;
  esac
fi

if [ -f "$LOG" ] && [ "$(wc -l < "$LOG")" -gt 400 ]; then
  tail -n 200 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
fi
