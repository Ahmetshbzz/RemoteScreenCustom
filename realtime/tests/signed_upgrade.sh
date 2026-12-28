#!/bin/bash
set -euo pipefail
# Uses the existing login signing identity but never starts or replaces services.
cd "$(dirname "$0")/../.."
unset RS_MAC_PASSWORD RS_PANEL_PASSWORD RS_TEST_ADHOC
source ./setup.sh
HOME_DIR=$(mktemp -d)
trap 'rm -rf "$HOME_DIR"' EXIT
SUPPORT="$HOME_DIR/Library/Application Support/RemoteScreenCustom"
APP="$HOME_DIR/Applications/Remote Screen.app"
mkdir -p "$SUPPORT"
deploy_binaries
write_auth
cp "$SUPPORT/auth.secret" "$HOME_DIR/before"
printf 'fixture' > "$SUPPORT/auth.secret.device.secret"
deploy_binaries
write_auth
cmp "$HOME_DIR/before" "$SUPPORT/auth.secret"
test "$(cat "$SUPPORT/auth.secret.device.secret")" = fixture
codesign --verify --strict "$APP"
for binary in "$SUPPORT"/{bin/remote-screen,capture,receiver,speaker,display-mode}; do
  codesign --verify --strict "$binary"
done
echo 'PASS two signed deployments in a disposable home preserve login and device record'
