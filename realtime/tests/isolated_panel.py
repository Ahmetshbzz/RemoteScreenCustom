#!/usr/bin/env python3
"""Real Rust and browser integration against synthetic AVC / PCM and mock input."""
import hashlib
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

ROOT = Path(__file__).resolve().parents[2]

def helper(path, code):
    path.write_text(f"#!{sys.executable}\n" + code)
    path.chmod(0o700)

def run():
    with tempfile.TemporaryDirectory(prefix="remote-screen-isolated-") as tmp:
        base=Path(tmp)
        (base/"bin").mkdir()
        shutil.copy2(ROOT/"target/release/remote-screen", base/"bin/remote-screen")
        # No captured pixels: this file is built from SyntheticFrame.swift.
        shutil.copy2(ROOT/"target/synthetic.packet",base/"synthetic.packet")
        helper(base/"capture", """
import json, os, struct, sys, threading, time
from pathlib import Path
frame=bytearray(Path(__file__).with_name("synthetic.packet").read_bytes())
print('event:{"permissionPending":true}',file=sys.stderr,flush=True)
def control():
    for line in sys.stdin:
        if line.startswith("{"):
            v=json.loads(line)
            if v.get("text")=="fixture-permission-loss":
                os._exit(2)
            if v.get("text")=="fixture-reject":
                print('event:{"inputRejected":true}',file=sys.stderr,flush=True)
    os._exit(0)
threading.Thread(target=control,daemon=True).start()
for i in range(1000):
    struct.pack_into(">I",frame,16,i*250000)
    try:
        sys.stdout.buffer.write(frame)
        sys.stdout.buffer.flush()
    except BrokenPipeError:
        break
    time.sleep(.25)
""")
        helper(base/"speaker", """
import sys,time
try:
    sys.stdout.buffer.write(b"\\x01");sys.stdout.buffer.flush()
    for data,count in [(bytes([1])*1920,5),(bytes(1920),30),(bytes([2])*1920,5),(bytes(1920),30),(bytes([3])*1920,5),(bytes(1920),300)]:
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
        server_env={"PATH":os.environ["PATH"],"RS_PORT":str(port),"RS_AUTH_FILE":str(auth)}
        with (base/"server.log").open("w") as log:
            server=subprocess.Popen([str(base/"bin/remote-screen")],env=server_env,stdout=log,stderr=log)
            try:
                for _ in range(100):
                    try:
                        urllib.request.urlopen(f"http://127.0.0.1:{port}/",timeout=.5).close()
                        break
                    except OSError: time.sleep(.1)
                else: raise RuntimeError("isolated server did not start")
                for name,engine in [("transport.cjs","chromium"),("desktop.cjs","webkit"),("desktop.cjs","chromium"),("microphone.cjs","webkit"),("speaker.cjs","chromium"),("speaker.cjs","webkit")]:
                    env["ENGINE"]=engine
                    subprocess.run(["node",str(ROOT/"realtime/tests"/name)],input=password+"\n",text=True,check=True,env=env,timeout=75)
                    if name=="transport.cjs":
                        assert (base/"mic-check").read_text()=="960:17"
                print("PASS all isolated panel transports and browsers")
            finally:
                server.terminate()
                try:server.wait(5)
                except subprocess.TimeoutExpired:server.kill();server.wait()

if __name__=="__main__":
    run()
