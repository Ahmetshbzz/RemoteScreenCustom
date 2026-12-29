#!/bin/bash
# Run after ./build.sh. Install to a disposable home and exercise only the
# loopback server, without starting the GUI launcher, tunnel or capture.
set -euo pipefail
cd "$(dirname "$0")/../.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export HOME="$tmp/Fresh Mac"
unset RS_TUNNEL_TOKEN_FILE RS_MAC_PASSWORD RS_PANEL_PASSWORD RS_DISPLAY_MODE RS_TURN_FILE RS_PUBLIC_HOST
source ./setup.sh
mkdir -p "$SUPPORT" "$AGENTS" "$tmp/bin"
# Force ad-hoc signing. Never query or unlock the developer's keychain.
printf '#!/bin/sh\nexit 1\n' > "$tmp/bin/security"
touch "$tmp/bin/cloudflared"
chmod 700 "$tmp/bin/"*
export PATH="$tmp/bin:$PATH"
RS_TEST_ADHOC=1 deploy_binaries
for binary in "$APP" "$SUPPORT"/{bin/remote-screen,display-mode,capture,speaker,receiver}; do
  codesign --verify "$binary"
done
write_auth
printf 'https://panel.example.invalid\n' > "$SUPPORT/origin"
install_agents
python3 - "$SUPPORT" "$AGENTS/local.remotescreencustom.panel.plist" <<'PY'
import hashlib, http.client, json, os, pathlib, plistlib, socket, subprocess, sys, time
base, plist = map(pathlib.Path, sys.argv[1:])
settings = plistlib.loads(plist.read_bytes())["EnvironmentVariables"]
assert settings["RS_DISPLAY_MODE"] == "2048x1280"
settings["RS_DISPLAY_MODE"] = "keep"
settings["HOME"] = os.environ["HOME"]
version = hashlib.sha256(pathlib.Path("target/panel.js").read_bytes()).hexdigest()
origin = settings["RS_ORIGIN"]
host = origin.split("://")[1]
password = (base / "panel-password").read_text().strip()
assert len(password) >= 20
# Missing installer state must not publish a sample password or silently
# create a verifier. Use only a disposable loopback port and temporary home.
with socket.socket() as sock:
    sock.bind(("127.0.0.1",0))
    port = sock.getsockname()[1]
missing = base / "missing.secret"
for external, auth_path in [(True, True), (True, False), (False, True)]:
    invalid = dict(settings, RS_PORT=str(port))
    invalid.pop("RS_PANEL_PASSWORD", None)
    if not external:
        invalid.pop("RS_ORIGIN", None)
    if auth_path:
        invalid["RS_AUTH_FILE"] = str(missing)
    else:
        invalid.pop("RS_AUTH_FILE", None)
    attempt = subprocess.run([base / "bin/remote-screen"], cwd=base, env=invalid,
                             capture_output=True, timeout=4)
    assert attempt.returncode and b"Missing panel credentials" in attempt.stderr
    assert not missing.exists()
print("PASS missing credentials stop the public or persistent panel")
for attempt in range(2):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    settings["RS_PORT"] = str(port)
    server = subprocess.Popen([base / "bin/remote-screen"], cwd=base, env=settings)
    try:
        for _ in range(100):
            assert server.poll() is None
            try:
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
                conn.connect()
                break
            except OSError:
                time.sleep(.1)
        else:
            raise RuntimeError("Local server failed to start")
        if attempt == 0:
            conn.request("GET", "/")
            response = conn.getresponse()
            assert response.status == 403
            response.read()
            conn.request("POST", "/api/login", json.dumps({"password":password,"remember":True}),
                         {"Host":host,"Origin":origin,"Content-Type":"application/json","X-Remote-Intent":"1"})
            response = conn.getresponse()
            assert response.status == 200
            cookie = response.getheader("Set-Cookie").split(";")[0]
            response.read()
        conn.request("GET", "/", headers={"Host":host,"Cookie":cookie})
        response = conn.getresponse()
        page = response.read().decode()
        assert response.status == 200 and 'data-session="active"' in page
        assert "/app.js?v=" + version in page
        conn.close()
    finally:
        server.terminate()
        server.wait(timeout=5)
print("PASS fresh deployment, login, version check and remembered session after restart")
PY

# The new app must satisfy the installed designated requirement. A different
# executable with a valid signature is not an acceptable replacement.
check_upgrade_identity "$APP" "$APP"
if check_upgrade_identity "$APP" "$SUPPORT/capture" 2>/dev/null; then exit 1; fi
check_upgrade_identity "$SUPPORT/capture" "$SUPPORT/capture"
if check_upgrade_identity "$SUPPORT/capture" "$SUPPORT/speaker" 2>/dev/null; then exit 1; fi
echo "PASS mismatched launcher and helper signing requirements refused"
