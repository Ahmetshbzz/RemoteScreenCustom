#!/bin/bash
# Gerçek sisteme dokunmadan isteğe bağlı kurulum ve doğrulama akışını dene.
set -euo pipefail
cd "$(dirname "$0")/../.."
repo="$PWD"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

run_case() (
  local flag="$1" mode="$2"
  export HOME="$tmp/home"
  rm -rf "$HOME"
  mkdir -p "$HOME"
  unset RS_INSTALL_EXTRAS RS_DISPLAY_MODE
  if [ "$flag" != unset ]; then export RS_INSTALL_EXTRAS="$flag"; fi
  source "$repo/setup.sh"
  record="$HOME/order"
  : > "$record"
  log() { :; }
  check_session() { echo check_session >> "$record"; }
  check_tunnel_inputs() { :; }
  ensure_xcode() { echo ensure_xcode >> "$record"; }
  first_login_preferences() { :; }
  set_login_password() { :; }
  ensure_homebrew() { :; }
  ensure_toolchain() { :; }
  prepare_turn() { :; }
  ensure_signing_identity() { :; }
  build_and_deploy() { echo build_and_deploy >> "$record"; }
  prepare_origin() { :; }
  install_agents() { :; }
  start_services() { echo start_services >> "$record"; }
  grant_permissions() { :; }
  panel_permissions_ready() { return 0; }
  install_blackhole() { echo "install:BlackHole 2ch" >> "$record"; }
  install_redbuttonquit() { echo "install:RedButtonQuit" >> "$record"; }
  install_chatgpt() { echo "install:ChatGPT" >> "$record"; return 7; }
  install_iterm2() { echo "install:iTerm2" >> "$record"; }
  install_antigravity_cli() { echo "install:Antigravity CLI" >> "$record"; }
  install_opencode() { echo "install:OpenCode" >> "$record"; }
  brew() { echo unexpected >> "$record"; return 99; }
  curl() { echo unexpected >> "$record"; return 99; }
  sudo() { echo unexpected >> "$record"; return 99; }

  plutil() {
    local file="" name arg
    for arg in "$@"; do file="$arg"; done
    name=${file##*/local.remotescreencustom.}
    name=${name%.plist}
    if [ "$name" = redbuttonquit ]; then return 1; fi
    if [ "$1" = -extract ]; then
      case "$2" in
        Label) echo "local.remotescreencustom.$name" ;;
        RunAtLoad) echo true ;;
        EnvironmentVariables.RS_DISPLAY_MODE) echo "$DISPLAY_MODE" ;;
      esac
    fi
    return 0
  }
  launchctl() { case "$*" in *redbuttonquit*) return 1 ;; *) return 0 ;; esac; }
  pgrep() { return 1; }
  need() { return 1; }
  running_pid() { echo 123; }
  system_profiler() { echo "BlackHole 2ch"; }
  codesign() {
    if [ "$1" = -dvvv ]; then echo "Authority=$SIGN_IDENTITY"; fi
    return 0
  }
  has_ice_server() { return 0; }
  write_auth() { :; }
  health_check() { :; }
  mkdir -p "$SUPPORT"
  echo "https://example.invalid" > "$SUPPORT/public-url"
  trap 'cp "$record" "$tmp/order" 2>/dev/null || true' EXIT
  status=0
  if [ "$mode" = install ]; then main || status=$?; else main "$mode" || status=$?; fi
  echo "$status" > "$tmp/status"
  exit 0
)

for mode in install --repair-extras --verify; do
  for flag in unset 0 true 1; do
    run_case "$flag" "$mode" > "$tmp/stdout" 2> "$tmp/stderr"
    grep '^install:' "$tmp/order" | sort > "$tmp/installed" || true
    : > "$tmp/expected"
    if [ "$mode" != --verify ]; then
      echo "install:BlackHole 2ch" >> "$tmp/expected"
      if [ "$flag" = 1 ]; then
        printf 'install:%s\n' RedButtonQuit ChatGPT iTerm2 "Antigravity CLI" OpenCode >> "$tmp/expected"
      fi
    fi
    LC_ALL=C sort "$tmp/expected" -o "$tmp/expected"
    LC_ALL=C sort "$tmp/installed" -o "$tmp/installed"
    if ! diff -u "$tmp/expected" "$tmp/installed"; then
      echo "FAIL $mode $flag" >&2
      cat "$tmp/stderr" >&2
      exit 1
    fi
    if grep -q unexpected "$tmp/order"; then echo "FAIL unexpected command" >&2; exit 1; fi
    status=$(cat "$tmp/status")
    if [ "$flag" = 1 ]; then
      if [ "$status" != 2 ]; then
        echo "FAIL expected verification failure: $mode $flag $status" >&2
        cat "$tmp/stderr" >&2
        exit 1
      fi
      for warning in RedButtonQuit "Antigravity CLI" OpenCode "Open Design" "Login configuration redbuttonquit" "LaunchAgent redbuttonquit"; do
        if ! grep -Fq -- "$warning" "$tmp/stderr"; then
          echo "FAIL missing warning: $warning" >&2
          cat "$tmp/stderr" >&2
          exit 1
        fi
      done
      if [ "$mode" != --verify ]; then
        grep -Fq "Optional installation failed (ChatGPT)" "$tmp/stderr"
      fi
    else
      if [ "$status" != 0 ]; then
        echo "FAIL default setup: $mode $flag $status" >&2
        cat "$tmp/stderr" >&2
        exit 1
      fi
    fi
    if [ "$mode" = install ]; then
      grep -Fx build_and_deploy "$tmp/order" >/dev/null
      grep -Fx start_services "$tmp/order" >/dev/null
    fi
  done
done
echo "PASS optional extras installation, repair and verification"
