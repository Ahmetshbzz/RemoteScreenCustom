#!/bin/bash
# İmzalı yardımcı uygulamayı doğrulayarak yükle; macOS izinlerini kullanıcı yönetir.
set -euo pipefail

APP=/Applications/RedButtonQuit.app
DOMAIN=com.redbuttonquit.app
LABEL=local.remotescreencustom.redbuttonquit
AGENT="$HOME/Library/LaunchAgents/$LABEL.plist"
VERSION=1.1.2
SHA256=da8c4c451e12feb112824ead84d7e58a550a99e2136329c4747bbeb5bad870c6
URL="https://github.com/initiator1/redbuttonquit/releases/download/v$VERSION/RedButtonQuit-$VERSION.dmg"

verify_app() {
  local candidate="$1"
  [ "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$candidate/Contents/Info.plist")" = "$DOMAIN" ]
  /usr/bin/codesign --verify --deep --strict "$candidate"
  /usr/bin/codesign -dv --verbose=4 "$candidate" 2>&1 | /usr/bin/grep -F 'Authority=Developer ID Application: INITIATOR LLC' >/dev/null
  /usr/sbin/spctl --assess --type execute --verbose=2 "$candidate"
}

if [ ! -d "$APP" ]; then
  temp=$(mktemp -d "${TMPDIR:-/tmp}/redbuttonquit.XXXXXXXX")
  mount="$temp/mount"
  mounted=0
  cleanup() {
    if [ "$mounted" = 1 ] && ! /usr/bin/hdiutil detach "$mount" -quiet; then
      echo "Could not detach the installer disk image: $mount" >&2
      return
    fi
    /bin/rm -rf "$temp"
  }
  trap cleanup EXIT
  mkdir -p "$mount"
  /usr/bin/curl --fail --location --silent --show-error --retry 2 --max-time 120 "$URL" -o "$temp/app.dmg"
  printf '%s  %s\n' "$SHA256" "$temp/app.dmg" | /usr/bin/shasum -a 256 -c -
  /usr/bin/hdiutil attach -nobrowse -readonly -mountpoint "$mount" "$temp/app.dmg" -quiet
  mounted=1
  verify_app "$mount/RedButtonQuit.app"
  /usr/bin/ditto "$mount/RedButtonQuit.app" "$APP"
fi
verify_app "$APP"

# Uzak ekran hizmetini kapatma; kullanıcının diğer ayarlarını koru.
if ! /usr/bin/defaults read "$DOMAIN" com.redbuttonquit.excludedBundleIDs 2>/dev/null | /usr/bin/grep -F 'local.remotescreencustom.panel' >/dev/null; then
  /usr/bin/defaults write "$DOMAIN" com.redbuttonquit.excludedBundleIDs -array-add local.remotescreencustom.panel
fi
if ! /usr/bin/defaults read "$DOMAIN" com.redbuttonquit.quitMode >/dev/null 2>&1; then
  /usr/bin/defaults write "$DOMAIN" com.redbuttonquit.quitMode -string lastWindow
fi
if ! /usr/bin/defaults read "$DOMAIN" com.redbuttonquit.recordHistory >/dev/null 2>&1; then
  /usr/bin/defaults write "$DOMAIN" com.redbuttonquit.recordHistory -bool false
fi

# Oturum açıldığında çalıştır; mevcut kullanıcı tercihlerini ve hizmetleri koru.
mkdir -p "$(dirname "$AGENT")"
if [ ! -f "$AGENT" ]; then
  cat > "$AGENT" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>local.remotescreencustom.redbuttonquit</string>
  <key>ProgramArguments</key><array><string>/usr/bin/open</string><string>-g</string><string>/Applications/RedButtonQuit.app</string></array>
  <key>RunAtLoad</key><true/>
</dict></plist>
PLIST
fi
/usr/bin/plutil -lint "$AGENT"
job="gui/$(id -u)/$LABEL"
/bin/launchctl enable "$job"
if ! /bin/launchctl print "$job" >/dev/null 2>&1; then
  /bin/launchctl bootstrap "gui/$(id -u)" "$AGENT"
fi
/bin/launchctl print "$job" >/dev/null
if ! /usr/bin/pgrep -u "$(id -u)" -x RedButtonQuit >/dev/null; then
  /usr/bin/open -g "$APP"
fi
for attempt in {1..15}; do
  if /usr/bin/pgrep -u "$(id -u)" -x RedButtonQuit >/dev/null; then
    echo "RedButtonQuit running. If prompted, enable Accessibility in System Settings."
    exit 0
  fi
  sleep 1
done
echo "RedButtonQuit failed to start." >&2
exit 1
