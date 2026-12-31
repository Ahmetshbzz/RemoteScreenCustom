#!/bin/bash
# Exercise the real setup entry point without installing apps or changing preferences.
set -euo pipefail
cd "$(dirname "$0")/../.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export HOME="$tmp"
source ./setup.sh
ROOT="$tmp"
mkdir -p "$ROOT/bootstrap"
cat > "$ROOT/bootstrap/install-redbuttonquit.sh" <<'STUB'
echo redbuttonquit >> "$HOME/order"
exit "$RESULT"
STUB
# Stop before any real system setup, even on installer failure.
check_session() { echo session > "$HOME/order"; }
ensure_xcode() {
  echo build >> "$HOME/order"
  if [ "$RESULT" = 0 ]; then
    test "${#warnings[@]}" = 0
  else
    test "${warnings[0]}" = RedButtonQuit
  fi
  exit 0
}
# Varsayılan kurulum ek araçları yüklememeli.
RESULT=0
export RESULT
unset RS_INSTALL_EXTRAS
( main )
diff -u <(printf '%s\n' session build) "$HOME/order"

export RS_INSTALL_EXTRAS=1
for RESULT in 0 1; do
  export RESULT
  ( main )
  diff -u <(printf '%s\n' session redbuttonquit build) "$HOME/order"
done
echo 'PASS RedButtonQuit setup order and failure handling'
