#!/bin/sh
set -eu
cd "$(dirname "$0")"
APP="$HOME/Applications/Remote Screen.app"
mkdir -p "$APP/Contents/MacOS"
cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Remote Screen</string>
<key>CFBundleIdentifier</key><string>local.remotescreencustom.panel</string>
<key>CFBundleExecutable</key><string>Panel</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST
swiftc -O Panel.swift DisplayMode.swift -o "$APP/Contents/MacOS/Panel"
"$(dirname "$0")/sign.sh" "$APP"
