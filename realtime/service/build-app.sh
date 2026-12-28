#!/bin/sh
set -eu
cd "$(dirname "$0")"
APP="${RS_APP_PATH:-$HOME/Applications/Remote Screen.app}"
mkdir -p "$APP/Contents/MacOS"
cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Remote Screen</string>
<key>CFBundleIdentifier</key><string>local.remotescreencustom.panel</string>
<key>CFBundleExecutable</key><string>Panel</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>2</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST
swiftc -O -parse-as-library -import-objc-header PanelBridge.h Panel.swift -o "$APP/Contents/MacOS/Panel"
./sign.sh "$APP"
