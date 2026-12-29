#!/usr/bin/env python3
"""Real Rust and browser integration against synthetic AVC / PCM and mock input."""
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

from loopback_stun import LoopbackStun

ROOT = Path(__file__).resolve().parents[2]

def helper(path, code):
    path.write_text(f"#!{sys.executable}\n" + code)
    path.chmod(0o700)

def run():
    with tempfile.TemporaryDirectory(prefix="remote-screen-isolated-") as tmp, LoopbackStun() as stun:
        base=Path(tmp)
        (base/"bin").mkdir()
        binary=Path(os.environ.get("RS_TEST_BINARY",str(ROOT/"target/release/remote-screen")))
        shutil.copy2(binary, base/"bin/remote-screen")
        # No captured pixels: this file is built from SyntheticFrame.swift.
        full = os.environ.get("RS_TEST_DETAIL") == "1" or os.environ.get("RS_TEST_CODEC_SWITCH") == "1"
        shutil.copy2(ROOT/("target/native-avc.packet" if full else "target/synthetic.packet"),base/"synthetic.packet")
        alternate=ROOT/"target/synthetic-motion.packet"
        if alternate.exists():shutil.copy2(alternate,base/"synthetic-motion.packet")
        if os.environ.get("RS_TEST_ONLY") == "field_keyboard.cjs": (base/"field-mode").touch()
        if os.environ.get("RS_TEST_ONLY") in ("hevc_rtc.cjs","transfer.cjs"):
            shutil.copy2(ROOT/("target/hevc-level93.packet" if os.environ.get("RS_TEST_HEVC_LEVEL93") == "1" else "target/hevc-hardware.packet"),base/"synthetic-hevc.packet")
            if os.environ.get("RS_TEST_HEVC_REJECT") == "1": (base/"reject-hevc").touch()
        helper(base/"capture", """
import json, os, struct, sys, threading, time
from pathlib import Path
root=Path(__file__).parent
frame=bytearray((root/"synthetic.packet").read_bytes())
alt_path=root/"synthetic-motion.packet"
alt=bytearray(alt_path.read_bytes()) if alt_path.exists() else frame
long_mode=(root/"long-mode").exists()
latency_mode=(root/"latency-mode").exists()
field_mode=(root/"field-mode").exists()
tap=threading.Event()
color=0
hevc_frame=bytearray((root/"synthetic-hevc.packet").read_bytes()) if (root/"synthetic-hevc.packet").exists() else None
hevc_enabled=False
idle_fps=4
print('event:{"permissionPending":true}',file=sys.stderr,flush=True)
if field_mode:
    def maps():
        while True:
            print('event:'+json.dumps({"fields":[[0.1,0.1,0.8,0.7,1],[0.1,0.1,0.8,0.1,0]]}),file=sys.stderr,flush=True)
            time.sleep(.25)
    threading.Thread(target=maps,daemon=True).start()
def control():
    global hevc_enabled,idle_fps
    for line in sys.stdin:
        if line.strip() in ("hevc", "hevc:93"):
            hevc_enabled=hevc_frame is not None and not (root/"reject-hevc").exists()
            if not hevc_enabled: print('event:{"codecUnavailable":"h265"}',file=sys.stderr,flush=True)
        elif line.strip()=="avc": hevc_enabled=False
        elif line.strip().startswith("idle-fps:"):
            rate=int(line.strip().split(":",1)[1])
            if rate in (2,4,6,8,10):
                idle_fps=rate
                print('event:'+json.dumps({"idleFps":rate}),file=sys.stderr,flush=True)
        elif line.startswith("{"):
            v=json.loads(line)
            if latency_mode and v.get("kind")=="tap":tap.set()
            if field_mode and v.get("kind") in ("tap","fieldProbe"):
                x,y=v.get("x",0),v.get("y",0)
                kind=1 if (0.1<=x<=0.9 and 0.2<y<=0.8) or y>=0.87 else 0
                # The bottom target is not in the map: a delayed reply must never leave fake active UI.
                if v.get("kind")=="fieldProbe" and y>=.87: continue
                if v.get("kind")=="tap" and y>=.87: time.sleep(.12)
                # Safari viewport can confirm before a late, incorrect Mac rejection.
                if v.get("kind")=="tap" and .65<=y<=.80:
                    time.sleep(.25)
                    kind=0
                event={"fieldType":kind, "fieldRect":[0.1,0.2,0.8,0.6,1] if y<.87 else [0.1,.87,.8,.12,1]}
                event["fieldTap" if v.get("kind")=="tap" else "fieldProbe"]=v.get("tapID" if v.get("kind")=="tap" else "probeID")
                print('event:'+json.dumps(event),file=sys.stderr,flush=True)
            if v.get("text")=="fixture-permission-loss":
                os._exit(2)
            if v.get("text")=="fixture-reject":
                print('event:{"inputRejected":true}',file=sys.stderr,flush=True)
    os._exit(0)
threading.Thread(target=control,daemon=True).start()
start=time.monotonic()
next_at=start
for i in range(15000 if long_mode else 1000):
    elapsed=time.monotonic()-start
    moving=long_mode and 20<=elapsed%30<25
    if tap.is_set():
        tap.clear()
        color=1-color
    current=hevc_frame if hevc_enabled else (alt if (moving and i%2) or (latency_mode and color) else frame)
    struct.pack_into(">I",current,16,int(elapsed*1000000))
    flags=struct.unpack_from(">I",current,12)[0]
    struct.pack_into(">I",current,12,(flags&~8) if moving else (flags|8))
    try:
        sys.stdout.buffer.write(current)
        sys.stdout.buffer.flush()
    except BrokenPipeError:
        break
    next_at+=1/60 if moving else 1/idle_fps
    wait=max(0,next_at-time.monotonic())
    if latency_mode:
        if tap.wait(wait):next_at=time.monotonic()
    else: time.sleep(wait)
""")
        helper(base/"speaker", """
import sys,time
try:
    sys.stdout.buffer.write(b"\\x01");sys.stdout.buffer.flush()
    for data,count in [(bytes([1])*1920,5),(bytes(1920),30),(bytes([2])*1920,5),(bytes(1920),30),(bytes([3])*1920,25),(bytes(1920),60),(bytes([4])*1920,25),
                       (bytes(1920),60),(bytes([5])*1920,25),(bytes(1920),60),
                       (bytes([6])*1920,25),(bytes(1920),300)]:
        for i in range(count):
            sys.stdout.buffer.write(data);sys.stdout.buffer.flush();time.sleep(.02)
except BrokenPipeError:
    pass
""")
        helper(base/"receiver", """
import sys
from pathlib import Path
sys.stdout.buffer.write(b"\\x01");sys.stdout.buffer.flush()
while True:
    data=sys.stdin.buffer.read(960)
    if not data:break
    Path(__file__).with_name("mic-check").write_text(str(len(data))+":"+str(data[0]))
""")
        password=secrets.token_hex(20)
        salt=secrets.token_bytes(32)
        auth=base/"auth.secret"
        auth.write_bytes(salt+hashlib.pbkdf2_hmac("sha256",password.encode(),salt,300000))
        auth.chmod(0o600)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1",0)); port=sock.getsockname()[1]
        env={**os.environ,"RS_TEST_PORT":str(port)}
        if os.environ.get("RS_TEST_ONLY") in ("typing_latency.cjs", "keyboard_resume.cjs", "ordered_paste.cjs", "editing.cjs"):
            subprocess.run(["swiftc", "-O", "-parse-as-library", "-D", "CADENCE_TEST",
                            *map(str, sorted((ROOT/"realtime").glob("*.swift"))), str(ROOT/"realtime/tests/TypingFixture.swift"),
                            "-o", str(base/"capture")], check=True)
            if os.environ.get("RS_TEST_ONLY") == "ordered_paste.cjs": (base/"ordered-paste").touch()
            if os.environ.get("RS_TEST_ONLY") == "keyboard_resume.cjs": (base/"keyboard-resume").touch()
            env["RS_TYPING_LOG"] = str(base/"typing.jsonl")
        server_env={"PATH":os.environ["PATH"],"HOME":str(base),"RS_PORT":str(port),"RS_AUTH_FILE":str(auth)}
        server_env["RS_ICE"] = json.dumps([{"urls":[stun.url],"username":"","credential":""}])
        if os.environ.get("RS_TEST_DISPLAY_RESTORE")=="1":
            # Simulate a virtual display that is still at 1x on login.
            # The test never reconfigures the host display.
            server_env["RS_DISPLAY_MODE"]="2048x1280"
            helper(base/"display-mode", """
from pathlib import Path
import sys, time
assert sys.argv[1:]==["2048x1280"]
state=Path(__file__).with_name("mode-checks")
with state.open("a") as log: log.write("x")
if state.read_text()=="x":
    # GUI setup waits for a simulated display. HTTP must already work.
    for _ in range(120):
        if state.with_name("http-ready").exists(): break
        time.sleep(.01)
    else: state.with_name("blocked").touch()
    print("1280x800")
else:
    print("2048x1280")
""")
        if os.environ.get("RS_TEST_ONLY") in ("metrics.cjs","warm_resume.cjs","mobile_idle.cjs","rtc-long.cjs","picture.cjs","rtc_recovery.cjs"):
            server_env["RS_RTC_ONLY"]="1"
        (base/"Desktop").mkdir()
        if os.environ.get("RS_TEST_FILE_UPLOAD") == "1":
            import base64
            sample=base/"Ekran görüntüsü.png"
            sample.write_bytes(base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1cAAAAASUVORK5CYII="))
            env["RS_TEST_UPLOAD_FIXTURE"]=str(sample)
        with (base/"server.log").open("w") as log:
            def launch():
                return subprocess.Popen([str(base/"bin/remote-screen")],env=server_env,stdout=log,stderr=log)
            started=time.monotonic()
            server=launch()
            try:
                for _ in range(100):
                    try:
                        urllib.request.urlopen(f"http://127.0.0.1:{port}/",timeout=.5).close()
                        break
                    except OSError: time.sleep(.1)
                else: raise RuntimeError("isolated server did not start")
                if os.environ.get("RS_TEST_DISPLAY_RESTORE")=="1":
                    (base/"http-ready").touch()
                    print("HTTP ready after",round((time.monotonic()-started)*1000),"ms",flush=True)
                    assert not (base/"blocked").exists(), "display initialization blocked HTTP"
                scenarios=[("transfer.cjs","webkit"),("metrics.cjs","webkit"),("metrics.cjs","chromium"),("rtc_recovery.cjs","webkit"),("rtc_recovery.cjs","chromium"),("picture.cjs","webkit"),("picture.cjs","chromium"),("mobile_idle.cjs","webkit"),("mobile_idle.cjs","chromium"),("warm_resume.cjs","chromium"),("warm_resume.cjs","webkit"),("precision.cjs","webkit"),("precision.cjs","chromium"),("file_upload.cjs","chromium"),("clipboard_migration.cjs","webkit"),("field_keyboard.cjs","webkit"),("field_keyboard.cjs","chromium"),("transport.cjs","chromium"),("input_route.cjs","chromium"),("desktop.cjs","webkit"),("desktop.cjs","chromium"),("microphone.cjs","webkit"),("speaker.cjs","chromium"),("speaker.cjs","webkit"),
                    ("network.cjs","chromium"),("network.cjs","webkit"),
                    ("latency.cjs","chromium"),("rtc-long.cjs","chromium"),("hevc_rtc.cjs","chromium")]
                only=os.environ.get("RS_TEST_ONLY")
                if only in ("typing_latency.cjs", "keyboard_resume.cjs", "ordered_paste.cjs", "editing.cjs", "updates.cjs"):
                    scenarios = [(only, "chromium"), (only, "webkit")]
                ran = 0
                for name,engine in scenarios:
                    if only and name!=only:continue
                    if name in ("transfer.cjs","metrics.cjs","rtc_recovery.cjs","picture.cjs","mobile_idle.cjs","hevc_rtc.cjs","field_keyboard.cjs","file_upload.cjs","clipboard_migration.cjs","input_route.cjs") and not only:continue
                    if name=="rtc-long.cjs" and not only and os.environ.get("RS_TEST_LONG")!="1":continue
                    if os.environ.get("RS_TEST_ENGINE") not in (None,engine):continue
                    ran += 1
                    env["ENGINE"]=engine
                    if name=="keyboard_resume.cjs":
                        (base/"typing.jsonl").unlink(missing_ok=True)
                    if name in ("rtc-long.cjs","latency.cjs"):
                        if not (base/"synthetic-motion.packet").exists():
                            raise RuntimeError("build the alternate synthetic frame first")
                        (base/("latency-mode" if name=="rtc-long.cjs" else "long-mode")).unlink(missing_ok=True)
                        (base/("long-mode" if name=="rtc-long.cjs" else "latency-mode")).touch()
                    else:
                        (base/"latency-mode").unlink(missing_ok=True)
                        (base/"long-mode").unlink(missing_ok=True)
                    command=["node",str(ROOT/"realtime/tests"/name)]
                    if name=="warm_resume.cjs" and os.environ.get("RS_TEST_RESTART")=="1":
                        # Only stop the temporary server we own. The browser keeps
                        # the same tab and must recover using its remembered cookie.
                        marker=base/("restart-"+engine)
                        with subprocess.Popen(command,stdin=subprocess.PIPE,text=True,
                                              env={**env,"RS_RESTART_MARKER":str(marker)}) as browser:
                            try:
                                browser.stdin.write(password+"\n")
                                browser.stdin.close()
                                deadline=time.monotonic()+65
                                while not marker.exists():
                                    if browser.poll() is not None or time.monotonic()>deadline:
                                        raise RuntimeError("browser did not reach restart checkpoint")
                                    time.sleep(.05)
                                server.terminate()
                                server.wait(timeout=5)
                                time.sleep(3)
                                server=launch()
                                if browser.wait(timeout=45):
                                    raise RuntimeError("browser failed after restart")
                            finally:
                                if browser.poll() is None: browser.kill()
                    else:
                        subprocess.run(command,input=password+"\n",text=True,check=True,env=env,timeout=260 if name=="rtc-long.cjs" else 85)
                    if os.environ.get("RS_TEST_DISPLAY_RESTORE")=="1":
                        assert (base/"mode-checks").read_text()=="xx"
                        print("PASS login and connection both checked the display before capture")
                    if os.environ.get("RS_TEST_FILE_UPLOAD") == "1":
                        assert (base/"Desktop"/sample.name).read_bytes() == sample.read_bytes()
                        assert (base/"Desktop"/"Ekran görüntüsü (2).png").read_bytes() == sample.read_bytes()
                        assert len(list((base/"Desktop").iterdir())) == 2
                        print("PASS original bytes, Unicode name, no overwrite, no partial files")
                    if name=="transport.cjs":
                        assert (base/"mic-check").read_text()=="960:17"
                if not ran:
                    raise ValueError("No matching isolated panel scenarios")
                print("PASS selected isolated panel scenarios")
            finally:
                server.terminate()
                try:server.wait(5)
                except subprocess.TimeoutExpired:server.kill();server.wait()

if __name__=="__main__":
    run()
