#!/bin/bash
# Turn on Accessibility and Screen Recording for the listed apps.
# SIP keeps the TCC database read-only, so this uses System Settings and the
# Mac login password when a dialog asks for it.
set -eu
PASSWORD="${RS_MAC_PASSWORD:-}"
APP_NAMES=("$@")
if [ "${#APP_NAMES[@]}" -eq 0 ]; then
  echo "usage: grant-privacy.sh AppName [AppName...]" >&2
  exit 1
fi

open_pane() {
  open "x-apple.systempreferences:com.apple.preference.security?$1" >/dev/null 2>&1 || true
  sleep 1.5
}

unlock_if_needed() {
  osascript - "$PASSWORD" <<'APPLESCRIPT' >/dev/null 2>&1 || true
on run argv
  set pw to item 1 of argv
  tell application "System Events"
    repeat with procName in {"SecurityAgent", "CoreServicesUIAgent", "UserNotificationCenter", "System Settings"}
      if exists process procName then
        tell process procName
          if exists (first window whose subrole is "AXDialog" or name contains "password" or name contains "Password") then
            try
              set value of text field 1 of window 1 to pw
              delay 0.2
              if exists button "Modify Settings" of window 1 then
                click button "Modify Settings" of window 1
              else if exists button "Allow" of window 1 then
                click button "Allow" of window 1
              else if exists button "OK" of window 1 then
                click button "OK" of window 1
              else
                keystroke return
              end if
            end try
          end if
          try
            if exists text field 1 of window 1 then
              set value of text field 1 of window 1 to pw
              delay 0.2
              keystroke return
            end if
          end try
        end tell
      end if
    end repeat
  end tell
end run
APPLESCRIPT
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
  unlock_if_needed
  local name
  for name in "${APP_NAMES[@]}"; do
    enable_named "$name"
    sleep 0.4
    unlock_if_needed
  done
}

grant_pane "Privacy_Accessibility"
grant_pane "Privacy_ScreenCapture"
osascript -e 'tell application "System Settings" to quit' >/dev/null 2>&1 || true
