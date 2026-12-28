#!/bin/sh
# Sign with a stable local identity when one exists. Ad-hoc signatures change
# on every rebuild, and macOS then drops Screen Recording and Accessibility.
set -eu
IDENTITY="${RS_SIGN_IDENTITY:-Remote Screen Local}"
PASSWORD="${RS_MAC_PASSWORD:-}"
KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"

if security find-identity -v -p codesigning 2>/dev/null | grep -F "$IDENTITY" >/dev/null; then
  if [ -n "$PASSWORD" ]; then
    security unlock-keychain -p "$PASSWORD" "$KEYCHAIN" >/dev/null 2>&1 || true
    security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$PASSWORD" "$KEYCHAIN" >/dev/null 2>&1 || true
  fi
  # A locked key can make codesign wait on a GUI prompt. Stop before replacing installed files.
  if perl -e 'alarm 20; exec @ARGV' codesign --force --sign "$IDENTITY" --timestamp=none "$@"; then
    exit 0
  fi
  echo "Stable signing failed." >&2
  exit 1
fi
if [ "${RS_TEST_ADHOC:-0}" != 1 ]; then
  echo "Missing signing identity: $IDENTITY" >&2
  exit 1
fi
codesign --force --sign - "$@"
