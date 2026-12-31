#!/bin/bash
# macOS için tek adımlı kurulum betiği.
# Gerekli uygulamaları ve Remote Screen'i kurar;
# paneli, tüneli ve gözetim servisini başlatır.
set -euo pipefail

ROOT=$(CDPATH= cd -- "$(dirname "${BASH_SOURCE[0]}")" && pwd)
USER_NAME=$(id -un)
HOME_DIR="$HOME"
SUPPORT="$HOME_DIR/Library/Application Support/RemoteScreenCustom"
APP="$HOME_DIR/Applications/Remote Screen.app"
AGENTS="$HOME_DIR/Library/LaunchAgents"
MAC_PASSWORD="${RS_MAC_PASSWORD:-}"
PANEL_PASSWORD="${RS_PANEL_PASSWORD-}"
# Keep installation credentials out of downloaded installers and app environments.
unset RS_MAC_PASSWORD RS_PANEL_PASSWORD
PANEL_PORT=8791
DISPLAY_MODE="${RS_DISPLAY_MODE:-2048x1280}"
case "$DISPLAY_MODE" in 2048x1280|1920x1200|keep) ;; *) echo "RS_DISPLAY_MODE must be 2048x1280, 1920x1200 or keep." >&2; exit 1 ;; esac
SIGN_IDENTITY="Remote Screen Local"
PUBLIC_HOST="${RS_PUBLIC_HOST:-}"
UID_NUM=$(id -u)

export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:$HOME_DIR/.opencode/bin:$HOME_DIR/.local/bin:$HOME_DIR/.cargo/bin:$PATH"
export RS_SIGN_IDENTITY="$SIGN_IDENTITY"

log() { printf '\n==> %s\n' "$*"; }
need() { command -v "$1" >/dev/null 2>&1; }

check_session() {
  if [ "$(uname -s)" != Darwin ] || [ "$UID_NUM" = 0 ] || ! launchctl print "gui/$UID_NUM" >/dev/null 2>&1; then
    echo "Run ./setup.sh as the signed-in macOS desktop user, without sudo." >&2
    return 1
  fi
  mkdir -p "$SUPPORT" "$HOME_DIR/Applications" "$AGENTS"
  chmod 700 "$SUPPORT"
}

# Keep errexit inside each installer, including installers that call exit.
# A conditional invocation would disable errexit throughout the function.
warnings=()
optional_install() {
  local title="$1" status
  shift
  set +e
  ( set -e; "$@" )
  status=$?
  set -e
  if [ "$status" -ne 0 ]; then
    warnings+=("$title")
    echo "Optional installation failed ($title). Continuing with Remote Screen." >&2
  fi
}

# Uzak ekranın gerektirdiği kurulumlar dışındaki uygulamalar yalnızca istenirse kurulur.
extras_enabled() {
  [ "${RS_INSTALL_EXTRAS:-0}" = 1 ]
}

optional_extra_install() {
  if ! extras_enabled; then return 0; fi
  optional_install "$@"
}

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
    echo "TURN anahtarı yok. Doğrudan WebRTC ve WebSocket yedeği kullanılabilir. Kısıtlı ağlar için RS_TURN_FILE ayarlayın." >&2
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
  if [ -z "$MAC_PASSWORD" ]; then return 0; fi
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
  if [ -z "$MAC_PASSWORD" ]; then return 0; fi
  security unlock-keychain -p "$MAC_PASSWORD" "$HOME_DIR/Library/Keychains/login.keychain-db" >/dev/null 2>&1 || true
}

ensure_xcode() {
  log "Checking Xcode command line tools"
  if ! swiftc --version >/dev/null 2>&1 && xcode-select -p >/dev/null 2>&1; then
    sudo xcodebuild -license accept >/dev/null 2>&1 || true
  fi
  if ! swiftc --version >/dev/null 2>&1 || ! xcrun --show-sdk-path >/dev/null 2>&1; then
    echo "The macOS SDK or Swift compiler is unavailable. Install Xcode and run setup again." >&2
    return 1
  fi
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
  if cargo --version >/dev/null 2>&1 && rustc --version >/dev/null 2>&1; then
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
  if ! python3 -c 'import hashlib, secrets, tempfile, sys; sys.exit(sys.version_info < (3, 8))' >/dev/null 2>&1; then
    brew_install formula python
    python3 -c 'import hashlib, secrets, tempfile, sys; sys.exit(sys.version_info < (3, 8))'
  fi
  if ! cargo --version >/dev/null 2>&1 || ! rustc --version >/dev/null 2>&1; then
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
  if system_profiler SPAudioDataType 2>/dev/null | grep -F "BlackHole 2ch" >/dev/null; then
    echo "BlackHole 2ch already available"
  else
    brew_install cask blackhole-2ch
    sudo killall coreaudiod >/dev/null 2>&1 || true
    sleep 2
  fi
  if ! system_profiler SPAudioDataType 2>/dev/null | grep -F "BlackHole 2ch" >/dev/null; then
    echo "BlackHole 2ch did not appear. A reboot may be required, then run this script again." >&2
    exit 1
  fi
  swiftc -O "$ROOT/realtime/service/set-audio.swift" -o "$SUPPORT/set-audio"
  "$SUPPORT/set-audio"
}

install_chatgpt() {
  log "Installing ChatGPT, Codex, and Skydive"
  if [ ! -d /Applications/ChatGPT.app ]; then brew_install cask chatgpt; fi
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

install_redbuttonquit() {
  log "Installing RedButtonQuit"
  /bin/bash "$ROOT/bootstrap/install-redbuttonquit.sh"
}

install_iterm2() {
  log "Installing iTerm2"
  # Mevcut terminali yeniden kurma veya kapatma.
  if [ ! -d /Applications/iTerm.app ] && [ ! -d "$HOME_DIR/Applications/iTerm.app" ]; then
    brew_install cask iterm2
  fi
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
  if [ -z "${OPENDESIGN_API_KEY:-}" ] && [ -n "${OPENDESIGN_API_KEY_FILE:-}" ]; then
    if [ ! -s "$OPENDESIGN_API_KEY_FILE" ]; then
      echo "Open Design key file is missing or empty." >&2
      return 1
    fi
    install -m 600 "$OPENDESIGN_API_KEY_FILE" "$HOME_DIR/.config/opencode/opendesign.key"
  fi
  if [ -z "${OPENDESIGN_API_KEY:-}" ] && [ ! -s "$HOME_DIR/.config/opencode/opendesign.key" ]; then
    log "Restoring Open Design key from the GitHub repository"
    if ! need gh; then
      brew_install formula gh
    fi
    if ! gh auth status --hostname github.com >/dev/null 2>&1; then
      if [ -t 0 ]; then
        echo "Sign in to GitHub to retrieve the Open Design key automatically."
        gh auth login --hostname github.com --git-protocol https --web
      else
        echo "GitHub CLI is not signed in; Open Design key missing." >&2
        return 1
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
      return 1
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
  if [ -e "$APP" ] || [ -e "$sign_dir/key.pem" ] || [ -e "$sign_dir/cert.pem" ]; then
    echo "Existing signing identity unavailable. Unlock or restore the login keychain." >&2
    return 1
  fi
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
  if [ -n "$MAC_PASSWORD" ]; then
    security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$MAC_PASSWORD" \
      "$HOME_DIR/Library/Keychains/login.keychain-db" >/dev/null 2>&1 || true
  fi
  # System trust can stall on a GUI certificate dialog; keep setup moving.
  perl -e 'alarm 20; exec @ARGV' sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain "$sign_dir/cert.pem" >/dev/null 2>&1 || true
  if ! security find-identity -v -p codesigning 2>/dev/null | grep -F "$SIGN_IDENTITY" >/dev/null; then
    echo "Could not create the code-signing identity. Deployment stopped." >&2
    return 1
  fi
}

build_and_deploy() {
  log "Building Remote Screen"
  cd "$ROOT"
  ./build.sh
  deploy_binaries
}

check_upgrade_identity() {
  local installed="$1" candidate="$2" requirement
  if [ -L "$installed" ]; then
    echo "Unexpected symlink at installed code path." >&2
    return 1
  fi
  [ -e "$installed" ] || return 0
  requirement=$(codesign -dr - "$installed" 2>&1 | sed -n 's/^# //;s/^designated => //p') || return 1
  if [ -z "$requirement" ] || ! codesign --verify --strict -R "=$requirement" "$candidate"; then
    echo "Signing identity changed. Preserving the installed Remote Screen and its permissions." >&2
    return 1
  fi
}

deploy_binaries() {
  swiftc -O realtime/service/DisplayMode.swift realtime/service/DisplayTool.swift -o target/display-mode
  local stage
  mkdir -p "$HOME_DIR/Applications"
  stage=$(mktemp -d "$HOME_DIR/Applications/.rs-stage.XXXXXXXX")
  RS_APP_PATH="$stage/Remote Screen.app" RS_MAC_PASSWORD="$MAC_PASSWORD" "$ROOT/realtime/service/build-app.sh"
  mkdir -p "$SUPPORT/bin"
  mkdir "$stage/bin"
  install -m 700 "$ROOT/target/release/remote-screen" "$stage/bin/remote-screen"
  local file
  for file in capture receiver speaker display-mode; do
    install -m 700 "$ROOT/target/$file" "$stage/$file"
  done
  RS_MAC_PASSWORD="$MAC_PASSWORD" "$ROOT/realtime/service/sign.sh" "$stage/bin/remote-screen" "$stage/capture" "$stage/receiver" "$stage/speaker" "$stage/display-mode"
  install -m 700 "$ROOT/realtime/service/watchdog.sh" "$stage/watchdog.sh"
  for file in "$stage/Remote Screen.app" "$stage"/{bin/remote-screen,capture,receiver,speaker,display-mode}; do
    codesign --verify --strict "$file"
  done
  check_upgrade_identity "$APP" "$stage/Remote Screen.app"
  for file in bin/remote-screen capture receiver speaker display-mode; do
    check_upgrade_identity "$SUPPORT/$file" "$stage/$file"
  done
  python3 "$ROOT/realtime/service/deploy.py" "$stage" "$SUPPORT" "$APP"
  rm -rf "$stage"
}

write_auth() {
  if [ "$#" -eq 0 ]; then log "Preparing the panel password"; fi
  PANEL_PASSWORD="$PANEL_PASSWORD" python3 - "$SUPPORT" "${1:-install}" <<'PYAUTH'
import hashlib, hmac, os, pathlib, secrets, sys, tempfile
base, mode = pathlib.Path(sys.argv[1]), sys.argv[2]
auth = base / "auth.secret"
saved = base / "panel-password"
password = os.environ["PANEL_PASSWORD"].encode()
if mode == "verify":
    password = b""

def valid(value):
    return 0 < len(value) <= 256 and b"\n" not in value and b"\r" not in value

def save(path, data):
    with tempfile.NamedTemporaryFile(dir=base, delete=False) as tmp:
        tmp.write(data)
    os.replace(tmp.name, path)

if password and not valid(password):
    sys.exit("Invalid RS_PANEL_PASSWORD (maximum 256 bytes, one line).")
for file in (auth, saved):
    if file.is_symlink() or (file.exists() and not file.is_file()):
        sys.exit("Invalid credential file: " + file.name)
    if file.exists() and file.stat().st_uid != os.getuid():
        sys.exit("Unexpected credential file owner: " + file.name)
    if file.exists() and file.stat().st_mode & 0o077 and (mode == "verify" or file == saved):
        sys.exit("Expected private permissions on " + file.name)
if mode == "verify" and not auth.exists():
    sys.exit("Missing panel verifier")
old = auth.read_bytes() if auth.exists() and auth.stat().st_size == 64 else None
if auth.exists() and old is None and not password:
    sys.exit("Invalid auth.secret. Restore the verifier or set RS_PANEL_PASSWORD.")
stored = None
if saved.exists() and not password:
    if saved.stat().st_size > 257:
        sys.exit("Invalid saved panel password")
    stored = saved.read_bytes()
    if stored.endswith(b"\n"):
        stored = stored[:-1]
    if not valid(stored):
        sys.exit("Invalid saved panel password")
    try:
        stored.decode("utf-8")
    except UnicodeDecodeError:
        sys.exit("Invalid saved panel password")
    # A previous run may have saved the password just before it was stopped.
    password = stored
if old is not None:
    matches = not password or hmac.compare_digest(
        old[32:], hashlib.pbkdf2_hmac("sha256", password, old[:32], 300000))
    if not matches and stored is not None:
        sys.exit("Panel credentials disagree. Preserving both files. Restore the matching password.")
    if matches:
        if mode == "install":
            auth.chmod(0o600)
            if password and stored is None:
                save(saved, password + b"\n")
            print("Existing panel password preserved.")
        sys.exit(0)
if mode != "install":
    sys.exit(0)
if not password:
    password = secrets.token_urlsafe(18).encode()
salt = os.urandom(32)
digest = hashlib.pbkdf2_hmac("sha256", password, salt, 300000)
if stored is None:
    save(saved, password + b"\n")
save(auth, salt + digest)
(base / "auth.secret.device.secret").unlink(missing_ok=True)
PYAUTH
}

write_plist() {
  local dest="$1"
  local tmp
  tmp=$(mktemp "$dest.XXXXXX")
  cat > "$tmp"
  plutil -lint "$tmp" >/dev/null
  mv -f "$tmp" "$dest"
}

named_tunnel_ready() {
  [ -s "$SUPPORT/tunnel.token" ] && return 0
  [ -f "$HOME_DIR/.cloudflared/cert.pem" ] || return 1
  ls "$HOME_DIR/.cloudflared/"*.json >/dev/null 2>&1
}

resolve_public_host() {
  # Kayıtlı özel alan adını koru; geçici tünel adresini yeniden kullanma.
  if [ -z "${RS_PUBLIC_HOST:-}" ] && [ -s "$SUPPORT/public-url" ]; then
    local previous
    previous=$(cat "$SUPPORT/public-url")
    case "$previous" in
      https://*.trycloudflare.com) ;;
      https://*)
        if [ -s "$SUPPORT/tunnel.token" ] || [ -n "${RS_TUNNEL_TOKEN_FILE:-}" ] || [ -z "$PUBLIC_HOST" ]; then
          PUBLIC_HOST="${previous#https://}"
        fi
        ;;
    esac
  fi
  if [ -z "$PUBLIC_HOST" ]; then
    echo "Adlandırılmış Cloudflare tüneli için RS_PUBLIC_HOST ile alan adını belirtin." >&2
    return 1
  fi
  [[ "$PUBLIC_HOST" =~ ^[a-zA-Z0-9.-]+$ ]] || return 1
}

write_named_tunnel_config() {
  local creds tunnel_id
  if [ -s "$SUPPORT/tunnel.token" ]; then
    if [ ! -e "$SUPPORT/config.yml" ]; then
      printf '{}\n' > "$SUPPORT/config.yml"
    fi
    resolve_public_host || return 1
    printf 'https://%s\n' "$PUBLIC_HOST" > "$SUPPORT/public-url"
    cp "$SUPPORT/public-url" "$SUPPORT/origin"
    return
  fi
  local files=("$HOME_DIR/.cloudflared/"*.json)
  if [ "${#files[@]}" != 1 ]; then
    echo "Multiple Cloudflare credentials. Select a tunnel with RS_TUNNEL_TOKEN_FILE." >&2
    return 1
  fi
  resolve_public_host || return 1
  creds="${files[0]}"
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

render_watchdog_plist() {
  # Şablondaki ev dizinini geçerli kullanıcının diziniyle değiştir.
  python3 - "$ROOT/realtime/service/local.remotescreencustom.watchdog.plist" "$HOME_DIR" <<'PYWATCHDOG'
import plistlib, sys

with open(sys.argv[1], "rb") as f:
    data = plistlib.load(f)
home = sys.argv[2]

def substitute(value):
    if isinstance(value, str):
        return value.replace("/Users/__USER__", home)
    if isinstance(value, list):
        return [substitute(item) for item in value]
    return value

sys.stdout.buffer.write(plistlib.dumps({key: substitute(value) for key, value in data.items()}, sort_keys=False))
PYWATCHDOG
}

install_agents() {
  log "Installing launch agents"
  local origin ice token_args="" rtc_only=0
  if [ -s "$SUPPORT/turn.secret" ]; then rtc_only=1; fi
  if [ -s "$SUPPORT/tunnel.token" ]; then
    token_args="<string>--token-file</string><string>$SUPPORT/tunnel.token</string>"
  fi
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
		<string>$rtc_only</string>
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
		$token_args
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

  render_watchdog_plist | write_plist "$AGENTS/local.remotescreencustom.watchdog.plist"
}

load_agent() {
  local label="$1"
  local plist="$AGENTS/$label.plist"
  launchctl bootout "gui/$UID_NUM/$label" >/dev/null 2>&1 || true
  if [ "$label" = local.remotescreencustom.tunnel ] && ! named_tunnel_ready; then
    : > "$SUPPORT/tunnel.log"
  fi
  launchctl enable "gui/$UID_NUM/$label"
  # RunAtLoad starts the job. A second kickstart would kill a starting tunnel.
  # bootout may return before launchd releases the label.
  local attempt=0
  until launchctl bootstrap "gui/$UID_NUM" "$plist"; do
    attempt=$((attempt+1))
    [ "$attempt" -lt 8 ] || return 1
    sleep 0.5
  done
}

wait_for_quick_tunnel() {
  log "Starting a temporary Cloudflare tunnel"
  load_agent local.remotescreencustom.tunnel
  local i=0 url=""
  while [ "$i" -lt 40 ]; do
    url=$("$SUPPORT/watchdog.sh" --quick-url)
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

check_tunnel_inputs() {
  local token="$SUPPORT/tunnel.token"
  if [ -n "$PUBLIC_HOST" ]; then
    [[ "$PUBLIC_HOST" =~ ^[a-zA-Z0-9.-]+$ ]] || { echo "Invalid public host" >&2; return 1; }
  fi
  if [ -s "$token" ] || [ -n "${RS_TUNNEL_TOKEN_FILE:-}" ] || named_tunnel_ready; then
    resolve_public_host || return 1
  fi
  if [ -L "$token" ] || { [ -e "$token" ] && { [ ! -f "$token" ] || [ ! -s "$token" ]; }; }; then
    echo "Invalid tunnel.token" >&2
    return 1
  fi
  if [ -n "${RS_TUNNEL_TOKEN_FILE:-}" ]; then
    if [ ! -f "$RS_TUNNEL_TOKEN_FILE" ] || [ ! -s "$RS_TUNNEL_TOKEN_FILE" ]; then
      echo "Empty or missing tunnel token" >&2
      return 1
    fi
    if [ -e "$token" ] && ! cmp -s "$RS_TUNNEL_TOKEN_FILE" "$token"; then
      echo "Existing tunnel token differs. Preserving it." >&2
      return 1
    fi
  elif [ ! -e "$token" ] && named_tunnel_ready; then
    local files=("$HOME_DIR/.cloudflared/"*.json)
    if [ "${#files[@]}" != 1 ]; then
      echo "Multiple Cloudflare credentials. Select a tunnel with RS_TUNNEL_TOKEN_FILE." >&2
      return 1
    fi
  fi
  return 0
}

prepare_origin() {
  check_tunnel_inputs || return 1
  local token="$SUPPORT/tunnel.token"
  if [ -n "${RS_TUNNEL_TOKEN_FILE:-}" ] && [ ! -e "$token" ]; then
    install -m 600 "$RS_TUNNEL_TOKEN_FILE" "$token"
  fi
  if named_tunnel_ready; then
    log "Using the named Cloudflare tunnel for $PUBLIC_HOST"
    write_named_tunnel_config
  else
    echo "https://example.trycloudflare.com" > "$SUPPORT/origin"
  fi
}

start_services() {
  log "Starting panel, tunnel, and watchdog"
  launchctl bootout "gui/$UID_NUM/local.remotescreencustom.watchdog" >/dev/null 2>&1 || true
  if ! named_tunnel_ready; then
    wait_for_quick_tunnel
    install_agents
  fi
  load_agent local.remotescreencustom.panel
  if named_tunnel_ready; then
    if [ -s "$SUPPORT/tunnel.token" ] &&
       launchctl print "gui/$UID_NUM/local.remotescreencustom.tunnel" 2>/dev/null |
         awk -v token="$SUPPORT/tunnel.token" '/state = running/ {running=1} index($0,token) {matched=1} END {exit !(running && matched)}'; then
      log "Keeping the active token tunnel"
    else
      load_agent local.remotescreencustom.tunnel
    fi
  fi
  load_agent local.remotescreencustom.watchdog
}

running_pid() {
  local info
  info=$(launchctl print "gui/$UID_NUM/local.remotescreencustom.$1" 2>/dev/null) || return 1
  printf '%s\n' "$info" | awk '
    $1=="state" && $2=="=" && $3=="running" {running=1}
    $1=="pid" && $2=="=" && $3~/^[1-9][0-9]*$/ {pid=$3}
    END {if (running && pid) print pid; else exit 1}'
}

panel_permissions_ready() {
  local pid offset result attempt version
  pid=$(running_pid panel) || return 1
  version=$(plutil -extract CFBundleVersion raw "$APP/Contents/Info.plist" 2>/dev/null) || return 1
  if [ "$version" = 1 ]; then
    echo "Legacy panel cannot confirm current permissions. Update the launcher." >&2
    return 1
  fi
  offset=$(stat -f %z "$SUPPORT/panel.log") || return 1
  for attempt in {1..12}; do
    if (( attempt % 4 == 1 )); then
      notifyutil -z 0 -p "local.remotescreencustom.permissions.$pid" || return 1
    fi
    sleep 0.1
    result=$(tail -c "+$((offset+1))" "$SUPPORT/panel.log" | grep -F "[permissions] pid=$pid " | tail -1 || true)
    if [ -n "$result" ]; then
      [ "$result" = "[permissions] pid=$pid screen=true access=true" ] &&
        [ "$(running_pid panel)" = "$pid" ]
      return
    fi
  done
  return 1
}

verify_display() {
  local details actual logical hz
  details=$(swift "$ROOT/realtime/service/InspectDisplay.swift") || return 1
  read -r actual logical hz <<< "$details"
  [[ "$actual" =~ ^[0-9]+x[0-9]+$ && "$logical" =~ ^[0-9]+x[0-9]+$ ]] || return 1
  echo "Display: $actual pixels, $logical logical, $hz Hz (requested $DISPLAY_MODE)"
  if [ "$DISPLAY_MODE" != keep ] && [ "$actual" != "$DISPLAY_MODE" ]; then
    warnings+=("Display $DISPLAY_MODE unavailable, active $actual")
  elif [ "$DISPLAY_MODE" = 2048x1280 ] && [ "$logical" != 1024x640 ]; then
    warnings+=("Expected 2x Retina, found $logical logical")
  fi
}

grant_permissions() {
  log "Granting Accessibility and Screen Recording"
  "$ROOT/realtime/service/grant-privacy.sh" "Remote Screen" || true
  sleep 1
  if ! panel_permissions_ready; then
    echo "Check macOS permissions. Reopen Remote Screen if macOS requests it." >&2
  fi
}

asset_matches() {
  local url="$1" digest="$2" actual
  shift 2
  actual=$(curl -fsS --compressed --max-time 10 "$@" "$url?v=$digest" 2>/dev/null |
    shasum -a 256 | awk '{print $1}') || return 1
  [ "$actual" = "$digest" ]
}

wait_for_panel() {
  local url="$1" js="$2" css="$3" retries="$4" page file expected
  shift 4
  while [ "$retries" -gt 0 ]; do
    if page=$(curl -fsS --max-time 4 "$@" "$url/" 2>/dev/null) &&
        [[ "$page" == *"/app.js?v=$js\""* && "$page" == *"/style.css?v=$css\""* ]]; then
      # Check delivered bytes even when the page references the right build.
      for file in app.js style.css; do
        if [ "$file" = app.js ]; then expected="$js"; else expected="$css"; fi
        if ! asset_matches "$url/$file" "$expected" "$@"; then
          sleep 1
          if ! asset_matches "$url/$file" "$expected" "$@"; then
            echo "Cannot confirm $file at $url." >&2
            return 1
          fi
        fi
      done
      return 0
    fi
    retries=$((retries - 1))
    sleep 1
  done
  return 1
}

health_check() {
  log "Checking the installed panel locally and through the tunnel"
  local public_url js css local_url page
  public_url=$(cat "$SUPPORT/public-url") || return 1
  [[ "$public_url" =~ ^https://[a-zA-Z0-9.-]+$ ]] || return 1
  local_url="http://127.0.0.1:$PANEL_PORT"
  local loopback=(-H "Host: ${public_url#https://}" --noproxy '*')
  if [ -f "$ROOT/target/panel.js" ]; then
    js=$(shasum -a 256 "$ROOT/target/panel.js" | awk '{print $1}') || return 1
    css=$(shasum -a 256 "$ROOT/realtime/style.css" | awk '{print $1}') || return 1
  else
    # Standalone --verify in a clean clone has no build. Pin both assets to
    # the installed loopback server, never to the public address.
    echo "No local build. Checking the installed panel against the public address."
    page=$(curl -fsS --max-time 4 "${loopback[@]}" "$local_url/" 2>/dev/null) || return 1
    [[ "$page" =~ /app\.js\?v=([a-f0-9]{64})\" ]] || return 1
    js="${BASH_REMATCH[1]}"
    [[ "$page" =~ /style\.css\?v=([a-f0-9]{64})\" ]] || return 1
    css="${BASH_REMATCH[1]}"
  fi
  [[ "$js" =~ ^[a-f0-9]{64}$ && "$css" =~ ^[a-f0-9]{64}$ ]] || return 1
  if ! wait_for_panel "$local_url" "$js" "$css" 20 "${loopback[@]}"; then
    echo "Installed panel unavailable. Check $SUPPORT/panel.log" >&2
    return 1
  fi
  echo "Local panel verified."
  if [ -f "$SUPPORT/panel-password" ]; then
    echo "Panel password file: $SUPPORT/panel-password"
  fi
  verify_display || warnings+=("Cannot inspect display")
  if panel_permissions_ready; then
    echo "Remote Screen permissions: granted"
  else
    warnings+=("Remote Screen permissions")
    echo "Check Screen Recording and Accessibility for Remote Screen in System Settings."
  fi
  if ! wait_for_panel "$public_url" "$js" "$css" 12; then
    echo "Cannot verify the installed panel at $public_url. Check $SUPPORT/tunnel.log and DNS." >&2
    return 1
  fi
  echo "Public panel verified: $public_url"
}

install_extras() {
  # BlackHole mikrofon aktarımı için varsayılan olarak kurulur.
  optional_install "BlackHole 2ch" install_blackhole
  optional_extra_install "iTerm2" install_iterm2
  optional_extra_install "Antigravity CLI" install_antigravity_cli
  optional_extra_install "OpenCode" install_opencode
}

# Check the saved WebRTC configuration without displaying ICE credentials.
has_ice_server() {
  python3 - "$1" <<'PYICE'
import json, plistlib, re, sys
try:
    with open(sys.argv[1], "rb") as f:
        raw = plistlib.load(f)["EnvironmentVariables"]["RS_ICE"]
    servers = json.loads(raw)
    if not isinstance(servers, list) or not servers:
        sys.exit(1)
    for server in servers:
        urls = server["urls"]
        if not isinstance(urls, list) or not urls:
            sys.exit(1)
        for url in urls:
            match = re.fullmatch(r"(?:stun|turn|turns):(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])"
                                 r"(?::([0-9]{1,5}))?(?:\?transport=(?:tcp|udp))?", url)
            if not match or (match[1] and not 1 <= int(match[1]) <= 65535):
                sys.exit(1)
except (OSError, ValueError, KeyError, TypeError, plistlib.InvalidFileException):
    sys.exit(1)
PYICE
}

verify_install() {
  local job file mode plist
  local login_jobs=(panel tunnel watchdog)
  local agent_jobs=(watchdog)
  if extras_enabled; then
    login_jobs+=(redbuttonquit)
    agent_jobs+=(redbuttonquit)
  fi
  for job in "${login_jobs[@]}"; do
    plist="$AGENTS/local.remotescreencustom.$job.plist"
    plutil -lint "$plist" >/dev/null 2>&1 &&
      [ "$(plutil -extract Label raw "$plist" 2>/dev/null)" = "local.remotescreencustom.$job" ] &&
      [ "$(plutil -extract RunAtLoad raw "$plist" 2>/dev/null)" = true ] || warnings+=("Login configuration $job")
  done
  for job in panel tunnel; do
    running_pid "$job" >/dev/null || warnings+=("Inactive service $job")
  done
  # The watchdog is periodic and the login helper exits after opening the app.
  for job in "${agent_jobs[@]}"; do
    launchctl print "gui/$UID_NUM/local.remotescreencustom.$job" >/dev/null 2>&1 || warnings+=("LaunchAgent $job")
  done
  if extras_enabled; then
    pgrep -u "$UID_NUM" -x RedButtonQuit >/dev/null || warnings+=("RedButtonQuit")
    [ -d /Applications/ChatGPT.app ] || warnings+=("ChatGPT")
    [ -d /Applications/iTerm.app ] || [ -d "$HOME_DIR/Applications/iTerm.app" ] || warnings+=("iTerm2")
    need agy || warnings+=("Antigravity CLI")
    need opencode || warnings+=("OpenCode")
    [ -s "$HOME_DIR/.config/opencode/opendesign.key" ] &&
      python3 -c 'import json,sys; sys.exit(not json.load(open(sys.argv[1])).get("providers",{}).get("opendesign"))' "$HOME_DIR/.config/opencode/opencode.json" 2>/dev/null || warnings+=("Open Design")
  fi
  system_profiler SPAudioDataType 2>/dev/null | grep -F "BlackHole 2ch" >/dev/null || warnings+=("BlackHole 2ch")
  for file in "$APP" "$SUPPORT"/{bin/remote-screen,capture,receiver,speaker,display-mode}; do
    codesign --verify --strict "$file" && codesign -dvvv "$file" 2>&1 | grep -Fx "Authority=$SIGN_IDENTITY" >/dev/null || warnings+=("Signature $file")
  done
  has_ice_server "$AGENTS/local.remotescreencustom.panel.plist" || warnings+=("Missing or invalid WebRTC ICE configuration")
  mode=$(plutil -extract EnvironmentVariables.RS_DISPLAY_MODE raw "$AGENTS/local.remotescreencustom.panel.plist" 2>/dev/null || true)
  [ "$mode" = "$DISPLAY_MODE" ] || warnings+=("LaunchAgent display $mode, expected $DISPLAY_MODE")
  write_auth verify || warnings+=("Panel credentials")
  health_check || warnings+=("Panel health check")
  finish_setup
}

finish_setup() {
  if [ "${#warnings[@]}" -gt 0 ]; then
    printf 'INCOMPLETE: %s\n' "${warnings[@]}" >&2
    return 2
  fi
  echo "Remote Screen verified: $(cat "$SUPPORT/public-url")"
}

main() {
  unset RS_TEST_ADHOC
  case "${1:-}" in
    --verify) verify_install; return ;;
    --repair-extras)
      check_session
      optional_extra_install "RedButtonQuit" install_redbuttonquit
      optional_extra_install "ChatGPT" install_chatgpt
      install_extras
      verify_install
      return ;;
    "") ;;
    *) echo "Usage: ./setup.sh [--verify|--repair-extras]" >&2; return 64 ;;
  esac
  check_session
  check_tunnel_inputs
  # Run independently of the panel build and public tunnel.
  optional_extra_install "RedButtonQuit" install_redbuttonquit
  ensure_xcode
  first_login_preferences
  set_login_password
  ensure_homebrew
  ensure_toolchain
  write_auth preflight
  prepare_turn
  ensure_signing_identity
  build_and_deploy
  write_auth
  prepare_origin
  install_agents
  start_services
  optional_extra_install "ChatGPT" install_chatgpt
  if ! panel_permissions_ready; then grant_permissions; fi
  install_extras
  verify_install
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then main "$@"; fi
