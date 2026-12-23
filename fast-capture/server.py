#!/usr/bin/env python3
"""Loopback-only listener; optional exact authorized HTTPS reverse-proxy origin."""
import base64, getpass, hashlib, hmac, http.server, json, math, os, secrets, socket, subprocess, tempfile, threading, time
from urllib.parse import urlsplit
import re
from pathlib import Path
from http.cookies import SimpleCookie
from collections import deque
ROOT=Path(__file__).resolve().parent
PORT=8768
ORIGIN=f"http://127.0.0.1:{PORT}"
HOST=f"127.0.0.1:{PORT}"
COOKIE="rs_session"
MAX_BODY=8192
KEYS={"Backspace","Enter","Escape","Tab","ArrowLeft","ArrowRight","ArrowDown","ArrowUp","Delete","Space"}
def normalize_input(data):
    kind=data.get("kind")
    if kind=="text":
        text=data.get("text")
        if not isinstance(text,str) or not text or len(text.encode("utf-16-le"))>1024: raise ValueError()
        return dict(kind=kind,text=text)
    if kind=="key":
        if data.get("key") not in KEYS: raise ValueError()
        return dict(kind=kind,key=data["key"])
    if kind not in ("tap","right","scroll","drag"): raise ValueError()
    clean=dict(kind=kind)
    for k in ("x","y")+ (("endX","endY") if kind=="drag" else ()):
        n=data.get(k)
        if type(n) not in (int,float) or not math.isfinite(n) or not 0<=n<=1: raise ValueError()
        clean[k]=n
    if kind=="scroll":
        dy=data.get("dy")
        if type(dy)!=int or not -100<=dy<=100: raise ValueError()
        clean["dy"]=dy
    return clean

class Backend:
    def __init__(self,mock):
        self.mock=mock
        self.capture_mode="mock" if mock else "snapshot"
        self.frame_rate=24 if mock else 12
        self.lock=threading.Lock()
        self.sock=None
        self.reader=None
        self.writer=None
        self.last_input=None
        if not mock:
            # LaunchServices starts an independently identified app bundle. The
            # private socket is same-user only (0700 directory), never TCP.
            app=ROOT.parent/"RemoteScreenCapture.app"
            if not app.is_dir():raise RuntimeError("Run ./build-app.sh first")
            with tempfile.TemporaryDirectory(prefix="rs-",dir="/tmp") as tmp:
                path=os.path.join(tmp,"native.sock")
                listener=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
                try:
                    listener.bind(path)
                    os.chmod(path,0o600)
                    listener.listen(1)
                    listener.settimeout(12)
                    subprocess.run(["/usr/bin/open","-n","-a",str(app),"--args","--socket",path],check=True)
                    self.sock,_=listener.accept()
                    self.sock.settimeout(15)
                    self.reader=self.sock.makefile("r",encoding="utf-8")
                    self.writer=self.sock.makefile("w",encoding="utf-8")
                finally:listener.close()
    def call(self,request):
        with self.lock:
            if self.mock:
                if request["action"]=="frame":
                    return dict(ok=True,mime="image/svg+xml",data=base64.b64encode((ROOT/"mock.svg").read_bytes()).decode())
                if request["action"]=="input":
                    self.last_input=request
                    return dict(ok=True)
                return dict(ok=True,mock=True,captureMode=self.capture_mode,maxFrameRate=self.frame_rate)
            self.writer.write(json.dumps(request)+"\n")
            self.writer.flush()
            result=json.loads(self.reader.readline(8_000_000))
            if request["action"]=="status":
                self.capture_mode=result.get("captureMode","snapshot")
            return result
    def close(self):
        if self.sock:
            try:self.sock.shutdown(socket.SHUT_RDWR)
            except OSError:pass
            for f in (self.reader,self.writer,self.sock):
                if f:f.close()

class Deployment:
    def __init__(self,external_origin=None):
        self.secure=bool(external_origin)
        self.origin=ORIGIN
        self.host=HOST
        self.cookie=COOKIE
        if external_origin:
            parsed=urlsplit(external_origin)
            if (parsed.scheme!="https" or not parsed.hostname or parsed.netloc!=parsed.hostname
                or parsed.path or parsed.query or parsed.fragment or
                not re.fullmatch(r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?",parsed.hostname)
                or "." not in parsed.hostname or ".." in parsed.hostname or
                parsed.hostname.endswith(".localhost") or external_origin!="https://"+parsed.hostname):
                raise ValueError("use an exact lowercase https://public-hostname with no path, query, port, or credentials")
            self.origin=external_origin
            self.host=parsed.hostname
            self.cookie="__Host-rs_session"
    def cookie_header(self,token,expire=False):
        result=f"{self.cookie}={token}; HttpOnly; SameSite=Strict; Path=/"
        if self.secure:result+="; Secure"
        if expire:result+="; Max-Age=0"
        return result

class State:
    def __init__(self,password,backend):
        self.salt=secrets.token_bytes(32)
        self.password_hash=self.hash(password)
        self.backend=backend
        self.lock=threading.Lock()
        self.sessions={}
        self.failed=deque()
        self.rates={}
    def hash(self,password):
        return hashlib.pbkdf2_hmac("sha256",password.encode(),self.salt,300_000)
    def login(self,password):
        with self.lock:
            now=time.monotonic()
            while self.failed and self.failed[0]<now-60: self.failed.popleft()
            if len(self.failed)>=5: return 429,None
            if not hmac.compare_digest(self.hash(password),self.password_hash):
                self.failed.append(now)
                return 401,None
            self.failed.clear()
            for token,(born,last) in list(self.sessions.items()):
                if now-born>14400 or now-last>1800: self.sessions.pop(token,None)
            if len(self.sessions)>=16: return 429,None
            token=secrets.token_urlsafe(32)
            self.sessions[token]=(now,now)
            return 200,token
    def verify(self,token):
        with self.lock:
            now=time.monotonic()
            val=self.sessions.get(token)
            if not val: return False
            if now-val[0]>14400 or now-val[1]>1800:
                self.sessions.pop(token,None)
                return False
            self.sessions[token]=(val[0],now)
            return True
    def rate(self,token,route,count):
        with self.lock:
            now=time.monotonic()
            self.rates={k:v for k,v in self.rates.items() if v and v[-1]>now-60}
            q=self.rates.setdefault((token,route),deque())
            while q and q[0]<now-1: q.popleft()
            if len(q)>=count:return False
            q.append(now)
            return True
    def logout(self,token):
        with self.lock:self.sessions.pop(token,None)

class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version="HTTP/1.0"
    server_version="RemoteScreenLocal/1"
    def log_message(self,*a): pass
    def reply(self,status,data=b"",mime="application/json",cookie=None):
        self.send_response(status)
        self.send_header("Content-Type",mime)
        self.send_header("Content-Length",str(len(data)))
        self.send_header("Cache-Control","no-store")
        self.send_header("X-Content-Type-Options","nosniff")
        self.send_header("X-Frame-Options","DENY")
        self.send_header("Referrer-Policy","no-referrer")
        self.send_header("Content-Security-Policy","default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'")
        if cookie:self.send_header("Set-Cookie",cookie)
        self.end_headers()
        try:self.wfile.write(data)
        except (BrokenPipeError,ConnectionResetError):pass
    def jsonreply(self,status,obj,cookie=None):
        self.reply(status,json.dumps(obj).encode(),"application/json",cookie)
    def valid_host(self):
        cfg=self.server.deployment
        if (self.headers.get("Host")!=cfg.host or self.headers.get("Upgrade") or self.headers.get("Origin") not in (None,cfg.origin)
            or self.headers.get("Sec-Fetch-Site")=="cross-site" or (cfg.secure and self.headers.get("X-Forwarded-Proto")!="https")):
            self.jsonreply(403,{"error":"forbidden"})
            return False
        return True
    def token(self):
        try:return SimpleCookie(self.headers.get("Cookie",""))[self.server.deployment.cookie].value
        except (KeyError,ValueError):return ""
    def auth(self):
        token=self.token()
        if not self.server.state.verify(token):
            self.jsonreply(401,{"error":"sign in"})
            return None
        return token
    def do_GET(self):
        if not self.valid_host():return
        assets={"/":("index.html","text/html; charset=utf-8"),"/app.js":("app.js","application/javascript"),"/style.css":("style.css","text/css")}
        if self.path in assets:
            name,mime=assets[self.path]
            return self.reply(200,(ROOT/name).read_bytes(),mime)
        if self.path not in ("/api/status","/api/frame"):
            return self.jsonreply(404,{"error":"not found"})
        token=self.auth()
        if not token:return
        limit=max(12,self.server.state.backend.frame_rate+2) if self.path=="/api/frame" else 12
        if not self.server.state.rate(token,self.path,limit):return self.jsonreply(429,{"error":"slow down"})
        action="frame" if self.path.endswith("frame") else "status"
        try:
            result=self.server.state.backend.call(dict(action=action))
            if action=="frame" and result.get("ok"):
                return self.reply(200,base64.b64decode(result["data"]),result["mime"])
            if action=="status" and result.get("ok"):
                result["captureMode"]=self.server.state.backend.capture_mode
                result["maxFrameRate"]=self.server.state.backend.frame_rate
            return self.jsonreply(200 if result.get("ok") else 409,result)
        except Exception:return self.jsonreply(503,{"error":"backend unavailable"})
    def do_POST(self):
        if not self.valid_host():return
        if self.headers.get("Origin")!=self.server.deployment.origin or self.headers.get("Content-Type")!="application/json" or self.headers.get("X-Remote-Intent")!="1":
            return self.jsonreply(403,{"error":"forbidden"})
        try:
            size=int(self.headers.get("Content-Length",0))
            if not 0<size<=MAX_BODY:raise ValueError()
            data=json.loads(self.rfile.read(size))
            if not isinstance(data,dict):raise ValueError()
        except (ValueError,TypeError):return self.jsonreply(400,{"error":"bad request"})
        if self.path=="/api/login":
            password=data.get("password")
            if not isinstance(password,str) or len(password)>256:return self.jsonreply(400,{"error":"bad request"})
            status,token=self.server.state.login(password)
            if token:
                return self.jsonreply(200,{"ok":True},self.server.deployment.cookie_header(token))
            return self.jsonreply(status,{"error":"incorrect password or rate limit"})
        token=self.auth()
        if not token:return
        if self.path=="/api/logout":
            self.server.state.logout(token)
            return self.jsonreply(200,{"ok":True},self.server.deployment.cookie_header("",expire=True))
        if self.path!="/api/input":return self.jsonreply(404,{"error":"not found"})
        if not self.server.state.rate(token,self.path,40):return self.jsonreply(429,{"error":"slow down"})
        try:
            clean=normalize_input(data)
        except (ValueError,TypeError):return self.jsonreply(400,{"error":"invalid input"})
        try:
            result=self.server.state.backend.call(dict(action="input",**clean))
            return self.jsonreply(200 if result.get("ok") else 409,result)
        except Exception:return self.jsonreply(503,{"error":"backend unavailable"})

def make_server(password,backend,external_origin=None):
    server=http.server.ThreadingHTTPServer(("127.0.0.1",PORT),Handler)
    server.state=State(password,backend)
    server.deployment=Deployment(external_origin)
    return server

def main():
    import argparse
    parser=argparse.ArgumentParser()
    parser.add_argument("--real",action="store_true",help="require Screen Recording and Accessibility consent")
    parser.add_argument("--fast-poll",action="store_true",help="allow up to 24fps polling with existing native app (actual FPS depends on capture/network)")
    parser.add_argument("--check-permissions",action="store_true",help="only open the dedicated app and inspect consent")
    parser.add_argument("--external-origin",help="authorized exact HTTPS origin e.g. https://desktop.example.com; never opens tunnel")
    args=parser.parse_args()
    Deployment(args.external_origin)
    if args.check_permissions:
        backend=Backend(False)
        try:print(backend.call({"action":"status"}))
        finally:backend.close()
        return
    password=getpass.getpass("Set a temporary password (at least 12 characters): ")
    if len(password)<12 or len(password)>256:raise SystemExit("Password must be 12–256 characters.")
    backend=Backend(not args.real)
    try:
        if args.real:
            status=backend.call({"action":"status"})
            print("Permissions:",status.get("permissions"))
            if not all(status.get("permissions",{}).get(k) is True for k in ("screenRecording","accessibility")):
                raise SystemExit("Permissions missing. See README; no capture or input attempted.")
        if args.fast_poll or backend.capture_mode=="stream-jpeg":backend.frame_rate=24
        print("Capture:",backend.capture_mode,"frame cap:",backend.frame_rate)
        server=make_server(password,backend,args.external_origin)
        print(f"Serving {'REAL' if args.real else 'MOCK'} at {server.deployment.origin}; bound to 127.0.0.1 only. Ctrl-C to stop.",flush=True)
        try:server.serve_forever()
        except KeyboardInterrupt:pass
        finally:server.server_close()
    finally:backend.close()
if __name__=="__main__":main()
