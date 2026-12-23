# Staged fast capture upgrade (not active)

The current live app, listener, tunnel and password have not been touched.
The production JS-only pacing change targets ~10.6fps rather than adding a
fixed 125ms delay after each capture. It still preserves one in-flight frame.

## Phase 1 — keep the currently consented macOS app and raise polling cap

This is the fastest reversible test, requiring a brief **server interruption**
but no modifications to the app bundle, its identity, or its OS permissions.

Only after coordinating with the owner:
1. Note the exact existing HTTPS hostname and have the owner keep the same
   existing password. Do not copy passwords into commands, shell history,
   URLs, logs or files. Leave the existing tunnel unchanged.
2. Stop only the existing foreground Python server process normally. Its
   native helper ends when the private socket closes. Wait for port 8768
   to be free. Do not stop or change cloudflared.
3. Start the staged server:
   ```sh
   cd ~/RemoteScreenCustom/fast-capture
   python3 server.py --real --fast-poll --external-origin https://EXACT-EXISTING-HOST
   ```
   Enter the same password at the interactive prompt. Verify its startup
   reports both ordinary OS permissions true and `Capture: snapshot frame cap: 24`.
   It still launches the original parent-folder RemoteScreenCapture.app.
4. Refresh the same Safari URL and sign in again. Server sessions are
   in memory; they cannot survive a process restart. The staged status API
   advertises `maxFrameRate:24` and the staged client targets ~23fps, with
   one outstanding frame, slower pacing during keyboard input and automatic
   backoff. Actual FPS is bounded by the snapshot call, encoding, network and
   decode. Measure it on the iPhone. No real FPS guarantee is made.

Rollback: Ctrl+C on staged server, then run original `~/RemoteScreenCustom/server.py
--real --external-origin https://EXACT-EXISTING-HOST` with the same temporary
password; refresh/sign in. Leave tunnel and app bundle alone.

## Phase 2 — optional continuous ScreenCaptureKit app

This solves screen acquisition overhead. Staged Native.swift uses supported
SCStream with 24fps request, queueDepth 3, CPU-only BGRA to JPEG conversion
at the existing maximum 1920 width and quality .80. It keeps only one newest
complete frame in memory and stops/clears after about 2 seconds of no frame
requests. The existing permission checks and input API are preserved.
The same native socket/API remains compatible. Compiles successfully; actual
screen stream, input latency, permission attribution and remote FPS have not
been verified. No native screen data was captured in staging.

Re-signing the existing ad-hoc app *may invalidate existing consent*.
Do not install unless separately approved. After coordinated shutdown of
the server, preserve the old source and exact signed app bundle with:
```sh
cd ~/RemoteScreenCustom
mkdir -p fast-capture/rollback
cp Native.swift fast-capture/rollback/Native.swift
ditto RemoteScreenCapture.app fast-capture/rollback/RemoteScreenCapture.app
cp fast-capture/Native.swift Native.swift
./build-app.sh
```
Check signature, then run the ordinary status-only permission check:
```sh
codesign --verify --strict --verbose=2 RemoteScreenCapture.app
python3 server.py --check-permissions
```
If permissions are false, stop; owner must approve the exact app in the normal
Privacy & Security UI or restore the original app. Never bypass TCC. Start
the staged server as documented above only when both values are true. It
recognizes `captureMode: stream-jpeg`; status negotiates the higher frame rate.
Verify an actual non-sensitive target locally and then only through the already
authorized exact HTTPS destination. Stop/rollback if frames or input fail.

To rollback updated app: stop staged server, move updated app to a separate
directory under fast-capture (do not overwrite the saved backup), restore
source and original signed app with `cp fast-capture/rollback/Native.swift Native.swift`
and `ditto fast-capture/rollback/RemoteScreenCapture.app RemoteScreenCapture.app`.
Verify its signature and ordinary permission status before restarting the
original server. The OS may still require owner consent again.

## Verified without touching the actual screen

- Existing and staged gesture, keyboard, pinch, viewport and cadence tests passed.
- Staged authorization tests on separate loopback port 8769 passed (external host
  and origin validation, Secure cookie, auth, logout, login limits and 24
  successive authenticated mock frame calls).
- NativeFast source compiled; installation and actual capture deferred.
- Synthetic 1920×1080 BGRA gradient JPEG + Base64 benchmark (same CPU encoder
  as staged native app, 60 samples): p50 3.17ms, p95 3.46ms, mean JPEG size
  220947 bytes. No screen data involved. This is not a real desktop/tunnel
  benchmark; desktop complexity and available bandwidth can vary widely.
- At 220KB per frame, 24fps would demand ~42Mbps before network overhead.
  Mobile data and RTT can be significant bottlenecks. The sequential fetch
  design naturally lowers FPS on slow networks; compression quality unchanged.
