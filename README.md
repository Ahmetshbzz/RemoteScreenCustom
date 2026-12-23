# Remote Screen Custom

## Canlı sürüm · geliştirme dalı

[Kurulum, ağ yapılandırması ve test sonuçları](realtime/README.md)

Swift ScreenCaptureKit → VideoToolbox H.264 → Rust / Axum → WebRTC → React.
Giriş için WebRTC DataChannel, yedek aktarım için WebSocket kullanılır.
Mac’te `./build.sh` ile derleyip `./Start.command` ile başlatın.
Sunucu yalnızca `127.0.0.1:8790` üzerinde dinler. Tünel kendiliğinden açılmaz.

---

## Legacy Python prototype (port 8768)

**This is not yet a remotely accessible iPhone desktop.** The server binds to
`127.0.0.1:8768` only. Mock mode is completely simulated. A real iPhone cannot
reach the Mac's loopback interface. Do not expose this development HTTP service
through a tunnel, router, proxy, LAN bind, or public URL. Any remote version
needs a separate review and explicit authorization, trusted HTTPS, Secure
cookies, and configurable exact host/origin validation.

## Try it locally (no screen or accessibility permission required)

Open Terminal on the Mac and run:

```sh
cd ~/RemoteScreenCustom
python3 server.py
```

Choose a fresh temporary password at the prompt (at least 12 characters). The
password isn't stored on disk or included in the URL. Open Mac Safari at
http://127.0.0.1:8768 and use the password. Mock mode displays a synthetic
desktop and accepts simulated input only. Log out and Ctrl+C in Terminal to
stop the server. No service is installed in the background.

- Tap the displayed desktop; right-click and drag modes are separate buttons.
- Zoom provides a larger view of small UI. Scroll buttons scroll the simulated
  remote desktop; zoomed view can pan with touch.
- Tap **Klavye** to focus a real editable text area (iOS can then show its own
  keyboard). Text is sent to the backend; special key buttons provide Return,
  Backspace, Esc, Tab and left/right arrows. Composition is handled before
  sending Unicode text.
- The display uses the actual image's letterboxed bounds when mapping touch,
  not the browser viewport. The backend maps normalized coordinates to the
  main Mac display's bounds.

## Native capture & input (not verified with actual permissions yet)

Native.swift uses public Apple ScreenCaptureKit SCScreenshotManager,
CoreGraphics CGEvent and Accessibility trust checks; it does not request
permissions or alter any OS security settings. It refuses to capture or
inject input unless *both* Screen Recording and Accessibility are already
granted by the user's normal system consent flow. Only the main display is
supported. The JPEG capture is requested at up to 1920 pixels across,
quality 80%; scheduling targets a maximum of ~8 frames/s, not a guaranteed
frame rate. Real latency and visual quality remain unmeasured.

Build the native helper with Apple's command-line developer tools:

```sh
swiftc -parse-as-library Native.swift -o Native
printf '{"action":"status"}\n' | ./Native
```

On this machine the helper compiled, but the preflight returned
`screenRecording: false` and `accessibility: false`. Real display and input
requests returned `permission-required` without executing either operation.

**Consent step, only if you choose to authorize this specific helper:**
Open System Settings → Privacy & Security. Examine the Screen & System Audio
Recording and Accessibility sections. Use the normal + app selector if the OS
allows you to add the exact `~/RemoteScreenCustom/Native` helper, and approve
it yourself in both sections. Restart the helper and repeat the status command.
macOS may attribute a CLI helper to its launcher. If the OS does not offer a
separate identifiable permission entry for this exact helper, stop here; do
not grant wider access to Terminal, Python, ChatGPT, or other apps as a
workaround. A dedicated signed app bundle may be needed. Do not bypass TCC.

Only after both values report true, if you want to test the real display
locally, stop any previous mock server and run:

```sh
python3 server.py --real
```

This still only listens on loopback. On the Mac, open the same local Safari
address, enter the new temporary password, and test with a non-sensitive
screen and harmless text target. Ctrl+C stops it. To revoke access, remove
the helper from both privacy permission sections.

## Security and verification

- Password-only form, PBKDF2-HMAC-SHA256 with a random salt in process memory.
- Random opaque session token in an HttpOnly, SameSite=Strict cookie. Session
  expires after 30 minutes idle / 4 hours maximum. Loopback-only HTTP requires
  a Secure cookie and TLS redesign before remote deployment.
- Exact Host and Origin checks; state-changing calls require JSON and a custom
  same-origin intent header. No CORS or unauthenticated WebSocket endpoints.
- Frame and all input endpoints require a valid session; logout invalidates it.
- Failed login rate-limited (5/minute); input and frame calls individually
  limited. Strict input validation and bounded request size. No arbitrary
  command endpoint. No external dependencies, no new tunnel, no launch agent.
- All requests are no-store; no password or event logging.

Run the HTTP security and mocked input tests (requires loopback socket permission):
```sh
python3 test_server.py
```

Tested on Grok Build macOS: Safari opened the local password form, accepted
a temporary test password, rendered the explicit mock display, focused the
keyboard text area, reported successful mock delivery of Turkish text and
a mock display tap, and signed out. Automated tests checked unauthorized
frame/input, correct password, cookie flags, origin and Host rejection,
WebSocket upgrade rejection, invalid input, Turkish/emoji text, logout,
and login rate limit. Test server was stopped. Actual iPhone Safari keyboard
behavior, portrait touch mapping, actual screen capture and input, network
latency, and remote transport are not verified.

## Update: dedicated app bundle and authorized HTTPS-tunnel mode

The dedicated application is `~/RemoteScreenCustom/RemoteScreenCapture.app`,
bundle ID `local.aras.remotescreencapture`. It is ad-hoc signed locally (not
notarized). `./build-app.sh` builds it; the current bundle's signature was
verified. Avoid rebuilding after granting consent because a new ad-hoc
signature can invalidate macOS's remembered consent. The Python server
launches the bundle via normal LaunchServices and uses a private, same-user
Unix socket in a temporary 0700 directory; it closes the connection when
finished, and the app exits. It does not use a launch agent or privileged
helper.

Check only the app's consent (no screen capture or input):
```sh
cd ~/RemoteScreenCustom
python3 server.py --check-permissions
```

This new, independently launched app returned Screen Recording=false and
Accessibility=false in a read-only check. If you choose to authorize it,
use System Settings → Privacy & Security → Screen & System Audio Recording
and Accessibility. In each section add the actual
`RemoteScreenCapture.app` bundle via the normal + app selector and manually
enable its toggle. Do not select Terminal, Python or ChatGPT. Re-run the
permission check, which must report both true. macOS determines its
attribution; independent app bundle and signature are verified, but successful
consent and real capture are not yet verified.

### HTTPS external mode, only after separate authorization and trusted TLS

The server now additionally accepts an optional exact HTTPS origin. It still
binds to 127.0.0.1 and does not create a tunnel. If the owner explicitly
authorizes a Cloudflare HTTPS tunnel, obtain its actual hostname, then run:
```sh
python3 server.py --external-origin https://desktop.example.com
```
Replace the example with the exact real external hostname (no slash or port).
This is mock-only, and the prototype rejects requests using a local or
different Host, a different Origin, a missing/non-HTTPS X-Forwarded-Proto,
or cross-site fetch metadata. It issues a `__Host-rs_session` cookie with
Secure, HttpOnly, SameSite=Strict, Path=/; the authenticated response must
actually be delivered over HTTPS. Configure the tunnel to preserve original
Host and supply X-Forwarded-Proto=https; verify this with the deployed URL
before relying on it. Do not set an origin Host override. Enforce HTTPS
at the edge. For a known trusted origin, remote transport tests are in
`python3 test_external.py`; simulated external requests passed without
starting a tunnel. Real capture permission remains separate. Only append
`--real` after verification of permissions and explicit authorization
to expose real screen/input at that exact destination. Stop the foreground
server and tunnel when testing finishes.
