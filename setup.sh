#!/bin/bash
# One-shot installer for a fresh Grok Build macOS cloud machine.
# Sets the login password, installs the apps used on this Mac, builds Remote
# Screen, and starts the panel, tunnel, and watchdog.
set -euo pipefail

ROOT=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
USER_NAME=$(id -un)
HOME_DIR=$(eval echo "~$USER_NAME")
SUPPORT="$HOME_DIR/Library/Application Support/RemoteScreenCustom"
APP="$HOME_DIR/Applications/Remote Screen.app"
AGENTS="$HOME_DIR/Library/LaunchAgents"
MAC_PASSWORD="${RS_MAC_PASSWORD:-}"
PANEL_PORT=8791
DISPLAY_MODE="${RS_DISPLAY_MODE:-2048x1280}"
case "$DISPLAY_MODE" in 2048x1280|1920x1200|keep) ;; *) echo "RS_DISPLAY_MODE must be 2048x1280, 1920x1200 or keep." >&2; exit 1 ;; esac
SIGN_IDENTITY="Remote Screen Local"
PUBLIC_HOST="${RS_PUBLIC_HOST:-screen.example.com}"
UID_NUM=$(id -u)

export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:$HOME_DIR/.opencode/bin:$HOME_DIR/.local/bin:$HOME_DIR/.cargo/bin:$PATH"
export RS_MAC_PASSWORD="$MAC_PASSWORD"
export RS_SIGN_IDENTITY="$SIGN_IDENTITY"

log() { printf '\n==> %s\n' "$*"; }
need() { command -v "$1" >/dev/null 2>&1; }

if [ "$(uname -s)" != "Darwin" ]; then
  echo "This installer is for macOS." >&2
  exit 1
fi

mkdir -p "$SUPPORT" "$HOME_DIR/Applications" "$AGENTS"
chmod 700 "$SUPPORT"

first_login_preferences() {
  # Existing machines keep their language, keyboard and Dock settings.
  if [ -f "$SUPPORT/auth.secret" ] || [ -f "$SUPPORT/desktop-ready" ]; then return; fi
  log "Türkçe, Türkçe Q ve görünür Dock hazırlanıyor"
  /usr/bin/swift "$ROOT/realtime/service/FirstLogin.swift"
  local hidden
  hidden=$(defaults read com.apple.dock autohide 2>/dev/null || echo 0)
  defaults write com.apple.dock autohide -bool false
  if [ "$hidden" != 0 ]; then killall -u "$USER_NAME" Dock 2>/dev/null || true; fi
  touch "$SUPPORT/desktop-ready"
}

prepare_turn() {
  local dest="$SUPPORT/turn.secret" source="${RS_TURN_FILE:-$SUPPORT/turn.secret}"
  if [ -z "${RS_TURN_FILE:-}" ] && [ ! -e "$dest" ]; then
    echo "TURN anahtarı yok. Yalnız doğrudan WebRTC kullanılabilir. Kısıtlı ağlar için RS_TURN_FILE ayarlayın." >&2
    return
  fi
  python3 - "$source" "$dest" <<'PYTURN'
import os, pathlib, re, sys, tempfile
src, dst = map(pathlib.Path, sys.argv[1:])
if not src.is_file() or src.is_symlink() or src.stat().st_size > 1024:
    sys.exit("Invalid TURN file")
data = src.read_bytes()
if not re.fullmatch(rb"[a-zA-Z0-9]+\r?\n[a-zA-Z0-9_.=-]+(?:\r?\n)?", data):
    sys.exit("Invalid TURN credentials")
if src.resolve() == dst.resolve():
    src.chmod(0o600)
else:
    with tempfile.NamedTemporaryFile(dir=dst.parent, delete=False) as temp:
        temp.write(data)
    os.replace(temp.name, dst)
PYTURN
}

set_login_password() {
  log "Setting the Mac login password"
  if dscl /Local/Default -authonly "$USER_NAME" "$MAC_PASSWORD" >/dev/null 2>&1; then
    echo "Login password already matches."
    return
  fi
  sudo dscl . -passwd "/Users/$USER_NAME" "$MAC_PASSWORD"
  dscl /Local/Default -authonly "$USER_NAME" "$MAC_PASSWORD" >/dev/null
  echo "Login password updated."
}

unlock_keychain() {
  security unlock-keychain -p "$MAC_PASSWORD" "$HOME_DIR/Library/Keychains/login.keychain-db" >/dev/null 2>&1 || true
}

ensure_xcode() {
  log "Checking Xcode command line tools"
  if ! need swiftc || ! need xcodebuild; then
    echo "Xcode or the Swift compiler is missing. Install Xcode, then run this script again." >&2
    exit 1
  fi
  sudo xcodebuild -license accept >/dev/null 2>&1 || true
}

ensure_homebrew() {
  log "Checking Homebrew"
  if ! need brew; then
    NONINTERACTIVE=1 /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
    if [ -x /opt/homebrew/bin/brew ]; then
      eval "$(/opt/homebrew/bin/brew shellenv)"
    fi
  fi
  need brew
}

brew_install() {
  local kind="$1"
  shift
  local item
  for item in "$@"; do
    if [ "$kind" = "cask" ]; then
      if brew list --cask "$item" >/dev/null 2>&1; then
        echo "$item already installed"
      else
        HOMEBREW_NO_AUTO_UPDATE=1 brew install --cask "$item"
      fi
    else
      if brew list --formula "$item" >/dev/null 2>&1; then
        echo "$item already installed"
      else
        HOMEBREW_NO_AUTO_UPDATE=1 brew install "$item"
      fi
    fi
  done
}

ensure_toolchain() {
  log "Installing build tools and tunnel"
  if need cargo && need rustc; then
    echo "Rust already installed: $(rustc --version)"
  elif need rustup; then
    rustup toolchain install stable
    rustup default stable
  else
    brew_install formula rust || true
  fi
  if need node && need npm; then
    echo "Node.js already installed: $(node --version)"
  else
    brew_install formula node
  fi
  if need cloudflared; then
    echo "cloudflared already installed"
  else
    brew_install formula cloudflared
  fi
  if ! need cargo || ! need rustc; then
    echo "Rust is still missing after install." >&2
    exit 1
  fi
  if ! need node || ! need npm; then
    echo "Node.js is still missing after install." >&2
    exit 1
  fi
  if ! need cloudflared; then
    echo "cloudflared is still missing after install." >&2
    exit 1
  fi
}

install_blackhole() {
  log "Installing BlackHole 2ch"
  if system_profiler SPAudioDataType 2>/dev/null | grep -q "BlackHole 2ch"; then
    echo "BlackHole 2ch already available"
  else
    brew_install cask blackhole-2ch
    sudo killall coreaudiod >/dev/null 2>&1 || true
    sleep 2
  fi
  if ! system_profiler SPAudioDataType 2>/dev/null | grep -q "BlackHole 2ch"; then
    echo "BlackHole 2ch did not appear. A reboot may be required, then run this script again." >&2
    exit 1
  fi
  swiftc -O "$ROOT/realtime/service/set-audio.swift" -o "$SUPPORT/set-audio"
  "$SUPPORT/set-audio"
}

install_chatgpt() {
  log "Installing ChatGPT, Codex, and Skydive"
  brew_install cask chatgpt
  if [ ! -d /Applications/ChatGPT.app ]; then
    echo "ChatGPT.app was not installed." >&2
    exit 1
  fi
  # First launch copies Codex Computer Use and Skydive into ~/.codex.
  # A freshly installed cask is often missing from Launch Services, so open the bundle path.
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f /Applications/ChatGPT.app >/dev/null 2>&1 || true
  if ! pgrep -x ChatGPT >/dev/null 2>&1; then
    open /Applications/ChatGPT.app
  fi
  local i=0
  while [ "$i" -lt 30 ]; do
    if [ -d "$HOME_DIR/.codex/computer-use/Codex Computer Use.app" ] || [ -d /Applications/ChatGPT.app/Contents/Resources/Skydive.app ]; then
      break
    fi
    sleep 1
    i=$((i + 1))
  done
}

install_desktop_utilities() {
  log "Installing iTerm2 and RedButtonQuit"
  # Mevcut terminali yeniden kurma veya kapatma.
  if [ ! -d /Applications/iTerm.app ] && [ ! -d "$HOME_DIR/Applications/iTerm.app" ]; then
    brew_install cask iterm2 || echo "iTerm2 installation failed; rerun setup to retry." >&2
  fi
  # Yardımcı uygulama kurulamazsa ana panel kurulumu devam eder.
  /bin/bash "$ROOT/bootstrap/install-redbuttonquit.sh" || echo "RedButtonQuit installation failed; rerun setup to retry." >&2
}

install_opencode() {
  log "Installing OpenCode"
  if [ ! -x "$HOME_DIR/.opencode/bin/opencode" ]; then
    curl -fsSL https://opencode.ai/v2/install | bash
  else
    echo "OpenCode already installed"
  fi
  export PATH="$HOME_DIR/.opencode/bin:$PATH"
  opencode --version
  mkdir -p "$HOME_DIR/.config/opencode"
  chmod 700 "$HOME_DIR/.config/opencode"
  local agent_source="$ROOT/bootstrap/opencode/AGENTS.md"
  local agent_dest="$HOME_DIR/.config/opencode/AGENTS.md"
  if [ ! -f "$agent_dest" ]; then
    install -m 600 "$agent_source" "$agent_dest"
    echo "Lexa global OpenCode instructions installed."
  elif cmp -s "$agent_source" "$agent_dest"; then
    echo "Lexa global OpenCode instructions already installed."
  else
    echo "Existing custom OpenCode AGENTS.md preserved."
  fi
  if [ -z "${OPENDESIGN_API_KEY:-}" ] && [ -n "${OPENDESIGN_API_KEY_FILE:-}" ]; then
    if [ ! -s "$OPENDESIGN_API_KEY_FILE" ]; then
      echo "Open Design key file is missing or empty." >&2
      return 1
    fi
    install -m 600 "$OPENDESIGN_API_KEY_FILE" "$HOME_DIR/.config/opencode/opendesign.key"
  fi
  if [ -z "${OPENDESIGN_API_KEY:-}" ] && [ ! -s "$HOME_DIR/.config/opencode/opendesign.key" ]; then
    log "Restoring Open Design key using the private GitHub repository"
    if ! need gh; then
      brew_install formula gh
    fi
    if ! gh auth status --hostname github.com >/dev/null 2>&1; then
      if [ -t 0 ]; then
        echo "Sign in to GitHub to retrieve the Open Design key automatically."
        gh auth login --hostname github.com --git-protocol https --web
      else
        echo "GitHub CLI is not signed in; continuing without the Open Design key." >&2
        return 0
      fi
    fi
    local key_tmp
    key_tmp=$(mktemp "$HOME_DIR/.config/opencode/.opendesign.key.XXXXXX")
    chmod 600 "$key_tmp"
    if gh api repos/Ahmetshbzz/RemoteScreenCustom/actions/variables/REMOTE_SCREEN_OPENDESIGN_KEY --jq .value > "$key_tmp" && [ -s "$key_tmp" ] && ! grep -qx 'null' "$key_tmp"; then
      mv -f "$key_tmp" "$HOME_DIR/.config/opencode/opendesign.key"
      echo "Open Design key restored without manual entry."
    else
      rm -f "$key_tmp"
      echo "Could not retrieve the Open Design key. Check GitHub account and repository access." >&2
      return 0
    fi
  fi
  if [ -n "${OPENDESIGN_API_KEY:-}" ]; then
    umask 077
    printf '%s' "$OPENDESIGN_API_KEY" > "$HOME_DIR/.config/opencode/opendesign.key"
    chmod 600 "$HOME_DIR/.config/opencode/opendesign.key"
  fi
  if [ -f "$HOME_DIR/.config/opencode/opendesign.key" ]; then
    python3 - "$HOME_DIR/.config/opencode/opencode.json" <<'PY'
import json, os, sys
path = sys.argv[1]
config = {}
if os.path.exists(path):
    with open(path) as fh:
        config = json.load(fh)
models = [
    "claude-haiku-5.5", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp",
    "deepseek-v4-pro", "deepseek-v4.1-flash", "deepseek-v4.1-flash-1214",
    "deepseek-v4.1-flash-eco", "deepseek-v4.1-flash-eco-1214", "glm-5.3-flash",
    "glm-5.3-flashx", "glm-5.4", "gpt-6-luna", "kimi-k2.7-code", "kimi-k3.2-flash",
    "magi-2", "mimo-v2.6-flash", "mimo-v2.6-pro", "minimax-m3.1-flash",
    "minimax-m4", "muse-ember-1.1",
]
config.setdefault("$schema", "https://opencode.ai/config.json")
providers = config.setdefault("providers", {})
providers["opendesign"] = {
    "name": "Open Design",
    "package": "@opencode/ai/providers/openai-compatible",
    "settings": {
        "baseURL": "https://amr-link.open-design.ai/v1",
        "apiKey": "{file:~/.config/opencode/opendesign.key}",
    },
    "models": {name: {"name": name} for name in models},
}
# Keep task context across compaction on fresh installations. Preserve
# explicit choices in existing OpenCode configurations.
compaction = config.setdefault("compaction", {})
compaction.setdefault("auto", True)
compaction.setdefault("background", False)
compaction.setdefault("keep", {}).setdefault("tokens", 30000)
config.setdefault("agents", {}).setdefault("compaction", {}).setdefault(
    "model", "opendesign/deepseek-v4.1-flash"
)
tmp = path + ".tmp"
with open(tmp, "w") as fh:
    json.dump(config, fh, indent=2)
    fh.write("\n")
os.chmod(tmp, 0o600)
os.replace(tmp, path)
PY
    echo "Open Design provider is configured."
  else
    echo "Open Design key not found. Set OPENDESIGN_API_KEY and run again to add that provider."
  fi
}

install_antigravity_cli() {
  log "Installing Google Antigravity CLI"
  export PATH="$HOME_DIR/.local/bin:$PATH"
  if ! need agy; then
    curl -fsSL https://antigravity.google/cli/install.sh | bash
  else
    echo "Antigravity CLI already installed"
  fi
  if ! need agy; then
    echo "Antigravity CLI is still missing after install." >&2
    return 1
  fi
  agy --version
  # Make the official user-local binary available in new Terminal sessions.
  local profile="$HOME_DIR/.zshrc"
  local path_line='export PATH="$HOME/.local/bin:$PATH"'
  if ! grep -Fq "$path_line" "$profile" 2>/dev/null; then
    printf '\n%s\n' "$path_line" >> "$profile"
  fi
}

ensure_signing_identity() {
  log "Preparing the local code-signing identity"
  unlock_keychain
  if security find-identity -v -p codesigning 2>/dev/null | grep -F "$SIGN_IDENTITY" >/dev/null; then
    echo "Signing identity already present"
    return
  fi
  local sign_dir="$SUPPORT/signing"
  mkdir -p "$sign_dir"
  chmod 700 "$sign_dir"
  openssl req -x509 -newkey rsa:2048 -sha256 -days 3650 -nodes \
    -keyout "$sign_dir/key.pem" -out "$sign_dir/cert.pem" \
    -subj "/CN=$SIGN_IDENTITY" \
    -addext "basicConstraints=critical,CA:FALSE" \
    -addext "keyUsage=critical,digitalSignature" \
    -addext "extendedKeyUsage=codeSigning" >/dev/null 2>&1
  local p12_pass
  p12_pass=$(openssl rand -hex 16)
  # OpenSSL 3+ defaults are rejected by macOS `security import` (MAC verification failed).
  if ! openssl pkcs12 -export -inkey "$sign_dir/key.pem" -in "$sign_dir/cert.pem" \
    -out "$sign_dir/identity.p12" -passout "pass:$p12_pass" -name "$SIGN_IDENTITY" \
    -legacy >/dev/null 2>&1; then
    openssl pkcs12 -export -inkey "$sign_dir/key.pem" -in "$sign_dir/cert.pem" \
      -out "$sign_dir/identity.p12" -passout "pass:$p12_pass" -name "$SIGN_IDENTITY" \
      -certpbe PBE-SHA1-3DES -keypbe PBE-SHA1-3DES -macalg sha1 >/dev/null 2>&1
  fi
  chmod 600 "$sign_dir/key.pem" "$sign_dir/cert.pem" "$sign_dir/identity.p12"
  security import "$sign_dir/identity.p12" -k "$HOME_DIR/Library/Keychains/login.keychain-db" \
    -P "$p12_pass" -T /usr/bin/codesign -T /usr/bin/security >/dev/null
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$MAC_PASSWORD" \
    "$HOME_DIR/Library/Keychains/login.keychain-db" >/dev/null 2>&1 || true
  # System trust can stall on a GUI certificate dialog; keep setup moving.
  perl -e 'alarm 20; exec @ARGV' sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain "$sign_dir/cert.pem" >/dev/null 2>&1 || true
  if ! security find-identity -v -p codesigning 2>/dev/null | grep -F "$SIGN_IDENTITY" >/dev/null; then
    echo "Could not create the code-signing identity. Builds will use an ad-hoc signature." >&2
  fi
}

build_and_deploy() {
  log "Building Remote Screen"
  cd "$ROOT"
  ./build.sh
  swiftc -O realtime/service/DisplayMode.swift realtime/service/DisplayTool.swift -o target/display-mode
  RS_MAC_PASSWORD="$MAC_PASSWORD" "$ROOT/realtime/service/build-app.sh"
  mkdir -p "$SUPPORT/bin"
  install -m 700 "$ROOT/target/display-mode" "$SUPPORT/display-mode.new"
  mv -f "$SUPPORT/display-mode.new" "$SUPPORT/display-mode"
  # Replace by rename so a running panel binary is not overwritten in place.
  cp "$ROOT/target/release/remote-screen" "$SUPPORT/bin/remote-screen.new"
  cp "$ROOT/target/capture" "$SUPPORT/capture.new"
  cp "$ROOT/target/receiver" "$SUPPORT/receiver.new"
  cp "$ROOT/target/speaker" "$SUPPORT/speaker.new"
  cp "$ROOT/realtime/service/watchdog.sh" "$SUPPORT/watchdog.sh"
  mv -f "$SUPPORT/bin/remote-screen.new" "$SUPPORT/bin/remote-screen"
  mv -f "$SUPPORT/capture.new" "$SUPPORT/capture"
  mv -f "$SUPPORT/receiver.new" "$SUPPORT/receiver"
  mv -f "$SUPPORT/speaker.new" "$SUPPORT/speaker"
  chmod 700 "$SUPPORT/bin/remote-screen" "$SUPPORT/capture" "$SUPPORT/receiver" "$SUPPORT/speaker" "$SUPPORT/watchdog.sh"
  RS_MAC_PASSWORD="$MAC_PASSWORD" "$ROOT/realtime/service/sign.sh" "$SUPPORT/bin/remote-screen" "$SUPPORT/display-mode" "$SUPPORT/capture" "$SUPPORT/receiver" "$SUPPORT/speaker" "$APP"
}

write_auth() {
  log "Preparing the panel password"
  local secret="$SUPPORT/auth.secret"
  local printed="$SUPPORT/panel-password"
  local password="${RS_PANEL_PASSWORD:-808080}"
  if [ -z "$password" ]; then
    echo "Panel password must not be empty." >&2
    exit 1
  fi
  rm -f "$secret" "$SUPPORT/auth.secret.device.secret"
  python3 - "$password" "$secret" <<'PY'
import hashlib, os, sys
password, path = sys.argv[1], sys.argv[2]
salt = os.urandom(32)
digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 300000, 32)
fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
os.write(fd, salt + digest)
os.close(fd)
PY
  umask 077
  printf '%s\n' "$password" > "$printed"
  chmod 600 "$printed"
  echo "Panel password saved to $printed"
}

write_plist() {
  local dest="$1"
  cat > "$dest"
  chmod 600 "$dest"
}

named_tunnel_ready() {
  [ -f "$HOME_DIR/.cloudflared/cert.pem" ] || return 1
  ls "$HOME_DIR/.cloudflared/"*.json >/dev/null 2>&1
}

write_named_tunnel_config() {
  local creds tunnel_id
  creds=$(ls "$HOME_DIR/.cloudflared/"*.json | head -n 1)
  tunnel_id=$(basename "$creds" .json)
  cat > "$SUPPORT/config.yml" <<EOF
tunnel: $tunnel_id
credentials-file: "$creds"
ingress:
  - hostname: $PUBLIC_HOST
    service: http://127.0.0.1:$PANEL_PORT
  - service: http_status:404
EOF
  chmod 600 "$SUPPORT/config.yml"
  printf 'https://%s\n' "$PUBLIC_HOST" > "$SUPPORT/public-url"
  printf 'https://%s\n' "$PUBLIC_HOST" > "$SUPPORT/origin"
}

install_agents() {
  log "Installing launch agents"
  local origin ice
  origin=$(tr -d '[:space:]' < "$SUPPORT/origin")
  ice='[{"urls":["stun:stun.cloudflare.com:3478"],"username":"","credential":""}]'

  write_plist "$AGENTS/local.remotescreencustom.panel.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>EnvironmentVariables</key>
	<dict>
		<key>RS_AUTH_FILE</key>
		<string>$SUPPORT/auth.secret</string>
		<key>RS_RTC_ONLY</key>
		<string>1</string>
		<key>RS_ICE</key>
		<string>$ice</string>
		<key>RS_ORIGIN</key>
		<string>$origin</string>
		<key>RS_PORT</key>
		<string>$PANEL_PORT</string>
		<key>RS_DISPLAY_MODE</key>
		<string>$DISPLAY_MODE</string>
	</dict>
	<key>KeepAlive</key>
	<true/>
	<key>Label</key>
	<string>local.remotescreencustom.panel</string>
	<key>ProcessType</key>
	<string>Interactive</string>
	<key>ProgramArguments</key>
	<array>
		<string>$APP/Contents/MacOS/Panel</string>
		<string>$SUPPORT/bin/remote-screen</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>StandardErrorPath</key>
	<string>$SUPPORT/panel.log</string>
	<key>ThrottleInterval</key>
	<integer>5</integer>
	<key>WorkingDirectory</key>
	<string>$SUPPORT</string>
</dict>
</plist>
EOF

  if named_tunnel_ready; then
    write_plist "$AGENTS/local.remotescreencustom.tunnel.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>KeepAlive</key>
	<true/>
	<key>Label</key>
	<string>local.remotescreencustom.tunnel</string>
	<key>ProcessType</key>
	<string>Interactive</string>
	<key>ProgramArguments</key>
	<array>
		<string>$(command -v cloudflared)</string>
		<string>tunnel</string>
		<string>--no-autoupdate</string>
		<string>--config</string>
		<string>$SUPPORT/config.yml</string>
		<string>run</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>StandardErrorPath</key>
	<string>$SUPPORT/tunnel.log</string>
	<key>ThrottleInterval</key>
	<integer>5</integer>
	<key>WorkingDirectory</key>
	<string>$SUPPORT</string>
</dict>
</plist>
EOF
  else
    write_plist "$AGENTS/local.remotescreencustom.tunnel.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>KeepAlive</key>
	<true/>
	<key>Label</key>
	<string>local.remotescreencustom.tunnel</string>
	<key>ProcessType</key>
	<string>Interactive</string>
	<key>ProgramArguments</key>
	<array>
		<string>$(command -v cloudflared)</string>
		<string>tunnel</string>
		<string>--no-autoupdate</string>
		<string>--url</string>
		<string>http://127.0.0.1:$PANEL_PORT</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>StandardErrorPath</key>
	<string>$SUPPORT/tunnel.log</string>
	<key>ThrottleInterval</key>
	<integer>5</integer>
	<key>WorkingDirectory</key>
	<string>$SUPPORT</string>
</dict>
</plist>
EOF
  fi

  write_plist "$AGENTS/local.remotescreencustom.watchdog.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>local.remotescreencustom.watchdog</string>
	<key>ProgramArguments</key>
	<array>
		<string>$SUPPORT/watchdog.sh</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>StartInterval</key>
	<integer>15</integer>
	<key>StandardErrorPath</key>
	<string>$SUPPORT/watchdog.log</string>
	<key>StandardOutPath</key>
	<string>$SUPPORT/watchdog.log</string>
</dict>
</plist>
EOF
}

load_agent() {
  local label="$1"
  local plist="$AGENTS/$label.plist"
  launchctl bootout "gui/$UID_NUM/$label" >/dev/null 2>&1 || true
  launchctl bootstrap "gui/$UID_NUM" "$plist"
  launchctl enable "gui/$UID_NUM/$label" >/dev/null 2>&1 || true
  launchctl kickstart -k "gui/$UID_NUM/$label" >/dev/null 2>&1 || true
}

wait_for_quick_tunnel() {
  log "Starting a temporary Cloudflare tunnel"
  : > "$SUPPORT/tunnel.log"
  load_agent local.remotescreencustom.tunnel
  local i=0 url=""
  while [ "$i" -lt 40 ]; do
    url=$(grep -Eo 'https://[a-zA-Z0-9.-]+\.trycloudflare\.com' "$SUPPORT/tunnel.log" | tail -n 1 || true)
    if [ -n "$url" ]; then
      printf '%s\n' "$url" > "$SUPPORT/public-url"
      printf '%s\n' "$url" > "$SUPPORT/origin"
      echo "Temporary address: $url"
      return
    fi
    sleep 1
    i=$((i + 1))
  done
  echo "Cloudflare did not publish a temporary address." >&2
  exit 1
}

prepare_origin() {
  if named_tunnel_ready; then
    log "Using the named Cloudflare tunnel for $PUBLIC_HOST"
    write_named_tunnel_config
  else
    echo "https://example.trycloudflare.com" > "$SUPPORT/origin"
  fi
}

start_services() {
  log "Starting panel, tunnel, and watchdog"
  if ! named_tunnel_ready; then
    wait_for_quick_tunnel
    install_agents
  fi
  load_agent local.remotescreencustom.panel
  if named_tunnel_ready; then
    load_agent local.remotescreencustom.tunnel
  fi
  load_agent local.remotescreencustom.watchdog
}

tcc_allowed() {
  local service="$1"
  local client="$2"
  local value
  value=$(sudo sqlite3 "/Library/Application Support/com.apple.TCC/TCC.db" \
    "SELECT auth_value FROM access WHERE service='$service' AND client='$client' LIMIT 1;" 2>/dev/null || true)
  [ "$value" = "2" ]
}

grant_permissions() {
  log "Granting Accessibility and Screen Recording"
  chmod +x "$ROOT/realtime/service/grant-privacy.sh"
  # Launch once so macOS records the apps in the privacy lists.
  open -a "$APP" >/dev/null 2>&1 || true
  open -a ChatGPT >/dev/null 2>&1 || true
  if [ -d "$HOME_DIR/.codex/computer-use/Codex Computer Use.app" ]; then
    open "$HOME_DIR/.codex/computer-use/Codex Computer Use.app" >/dev/null 2>&1 || true
  fi
  if [ -d "$HOME_DIR/.codex/skydive/Skydive.app" ]; then
    open "$HOME_DIR/.codex/skydive/Skydive.app" >/dev/null 2>&1 || true
  elif [ -d /Applications/ChatGPT.app/Contents/Resources/Skydive.app ]; then
    open /Applications/ChatGPT.app/Contents/Resources/Skydive.app >/dev/null 2>&1 || true
  fi
  sleep 2
  RS_MAC_PASSWORD="$MAC_PASSWORD" "$ROOT/realtime/service/grant-privacy.sh" \
    "Remote Screen" "ChatGPT" "Codex" "Codex Computer Use" "Skydive" || true
  sleep 1
  launchctl kickstart -k "gui/$UID_NUM/local.remotescreencustom.panel" >/dev/null 2>&1 || true
  sleep 2
}

health_check() {
  log "Checking the panel"
  local i=0 local_code="" public_code="" public_url=""
  while [ "$i" -lt 20 ]; do
    local_code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "http://127.0.0.1:$PANEL_PORT/" || true)
    case "$local_code" in
      200|401|403) break ;;
    esac
    sleep 1
    i=$((i + 1))
  done
  public_url=$(tr -d '[:space:]' < "$SUPPORT/public-url")
  public_code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$public_url" || true)
  echo
  echo "Mac login password: $MAC_PASSWORD"
  if [ -f "$SUPPORT/panel-password" ]; then
    echo "Panel password: $(cat "$SUPPORT/panel-password")"
  else
    echo "Panel password: unchanged (already stored on this Mac)"
  fi
  echo "Local panel: HTTP $local_code"
  echo "Public panel: $public_url  HTTP $public_code"
  if tcc_allowed kTCCServiceScreenCapture local.remotescreencustom.panel && tcc_allowed kTCCServiceAccessibility local.remotescreencustom.panel; then
    echo "Remote Screen permissions: granted"
  else
    echo "Remote Screen permissions: open System Settings and allow Screen Recording and Accessibility if the stream does not start."
  fi
  echo "ChatGPT, OpenCode and Antigravity CLI are installed. Sign in interactively on a new machine."
  case "$local_code" in
    200|401|403) ;;
    *) echo "The panel did not start." >&2; exit 1 ;;
  esac
}

ensure_xcode
first_login_preferences
set_login_password
ensure_homebrew
install_desktop_utilities
ensure_toolchain
prepare_turn
install_blackhole
install_chatgpt
install_opencode
install_antigravity_cli
ensure_signing_identity
build_and_deploy
write_auth
prepare_origin
install_agents
start_services
grant_permissions
health_check
