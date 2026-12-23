#!/bin/sh
# Sign with a stable local identity when one exists. Ad-hoc signatures change
# on every rebuild, and macOS then drops Screen Recording and Accessibility.
set -eu
IDENTITY="${RS_SIGN_IDENTITY:-Remote Screen Local}"
if security find-identity -v -p codesigning 2>/dev/null | grep -F "$IDENTITY" >/dev/null; then
  codesign --force --sign "$IDENTITY" --timestamp=none "$@"
else
  codesign --force --sign - "$@"
fi
