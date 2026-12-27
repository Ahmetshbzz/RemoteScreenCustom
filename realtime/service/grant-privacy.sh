#!/bin/bash
# Turn on Accessibility and Screen Recording for the listed apps.
# SIP keeps the TCC database read-only, so this uses System Settings and the
# user confirms any macOS authentication prompts in person.
set -eu
APP_NAMES=("$@")
if [ "${#APP_NAMES[@]}" -eq 0 ]; then
  echo "usage: grant-privacy.sh AppName [AppName...]" >&2
  exit 1
fi

open_pane() {
  open "x-apple.systempreferences:com.apple.preference.security?$1" >/dev/null 2>&1 || true
  sleep 1.5
}

enable_named() {
  local target="$1"
  osascript - "$target" <<'APPLESCRIPT' >/dev/null 2>&1 || true
on run argv
  set targetName to item 1 of argv
  tell application "System Events"
    if not (exists process "System Settings") then return
    tell process "System Settings"
      set frontmost to true
      delay 0.4
      set uiElems to entire contents of window 1
      repeat with e in uiElems
        try
          set n to name of e
          set r to role of e
          if n is targetName or n contains targetName then
            -- Prefer the switch on the same row.
            try
              set rowRef to e
              if r is not "AXRow" then
                try
                  set rowRef to value of attribute "AXParent" of e
                end try
              end if
              set kids to entire contents of rowRef
              repeat with k in kids
                try
                  if role of k is "AXCheckBox" or role of k is "AXSwitch" then
                    if value of k is 0 then click k
                  end if
                end try
              end repeat
            end try
          end if
        end try
      end repeat
    end tell
  end tell
end run
APPLESCRIPT
}

grant_pane() {
  local pane="$1"
  open_pane "$pane"
  local name
  for name in "${APP_NAMES[@]}"; do
    enable_named "$name"
    sleep 0.4
  done
}

grant_pane "Privacy_Accessibility"
grant_pane "Privacy_ScreenCapture"
