#!/bin/sh
set -eu
cd "$(dirname "$0")"
APP="RemoteScreenCapture.app"
mkdir -p "$APP/Contents/MacOS"
cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Remote Screen Capture</string>
<key>CFBundleDisplayName</key><string>Remote Screen Capture</string>
<key>CFBundleIdentifier</key><string>local.aras.remotescreencapture</string>
<key>CFBundleExecutable</key><string>RemoteScreenCapture</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>0.2</string>
<key>CFBundleVersion</key><string>2</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST
swiftc -parse-as-library Native.swift -o "$APP/Contents/MacOS/RemoteScreenCapture"
codesign --force --sign - --identifier local.aras.remotescreencapture "$APP"
codesign --verify --strict --verbose=2 "$APP"
