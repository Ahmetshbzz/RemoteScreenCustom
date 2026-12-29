import type { Metrics, Timer } from "./panelTypes.ts";
import { messageOf } from "./panelTypes.ts";
import type { LucideIcon } from "lucide-react";
import { desktopLabels } from "./desktopLabels.ts";
import { PictureButton } from "./PictureButton.tsx";
import Tools from "./Tools.tsx";
import FileTransfer from "./FileTransfer.tsx";
import Microphone from "./audio/Microphone.tsx";
import Speaker from "./audio/Speaker.tsx";
import React, { useState, useLayoutEffect, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  Monitor,
  ChevronDown,
  Maximize,
  Minimize,
  MousePointer2,
  Crosshair,
  Keyboard,
  Mouse,
  Move,
  ZoomIn,
  Activity,
  X,
  LogOut,
  KeyboardOff,
  ClipboardPaste,
  ShieldCheck,
  Eye,
  EyeOff,
  ArrowRight,
  LockKeyhole,
  Delete,
  CornerDownLeft,
  ArrowLeft,
  ArrowUp,
  ArrowDown,
} from "lucide-react";
import { followSession } from "./resume.ts";
import { post, bindSurface } from "./app.ts";
import { readStreamPreference, saveStreamPreference } from "./streamPreference.ts";

// Remove screenshots left by older builds, including before login.
try {
  sessionStorage.removeItem("rs-last-frame");
} catch {}

function Login({ onSuccess, message, canRemember }: {onSuccess:()=>void;message:string;canRemember:boolean}) {
  const [shown, reveal] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function submit(event:React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const field = event.currentTarget.elements.namedItem("password");
    if (!(field instanceof HTMLInputElement)) return;
    const remember=event.currentTarget.elements.namedItem("remember");
    setBusy(true);
    setError("");
    try {
      await post("login", {
        password: field.value,
        remember: remember instanceof HTMLInputElement && remember.checked === true,
      });
      field.value = "";
      onSuccess();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form id="login" onSubmit={submit}>
      <div className="mark">
        <Monitor size={44} strokeWidth={1.6} />
        <MousePointer2 size={24} fill="currentColor" />
      </div>
      <h1>Mac’e bağlan</h1>
      <p>Mac’inde oluşturduğun parolayı gir.</p>
      <div className="secret">
        <LockKeyhole size={18} />
        <input
          name="password"
          id="password"
          type={shown ? "text" : "password"}
          aria-label="Oturum parolası"
          placeholder="Oturum parolası"
          maxLength={256}
          autoComplete="current-password"
          required
        />
        <button
          type="button"
          id="reveal"
          aria-label={shown ? "Parolayı gizle" : "Parolayı göster"}
          onClick={() => reveal(!shown)}
        >
          {shown ? <EyeOff /> : <Eye />}
        </button>
      </div>
      {canRemember && (
        <label className="remember">
          <input name="remember" type="checkbox" defaultChecked />
          Bu cihazı 30 gün hatırla
        </label>
      )}
      <button type="submit" disabled={busy}>
        {busy ? "Bağlanıyor…" : "Bağlan"}
        <ArrowRight size={19} />
      </button>
      <p role="alert" id="login-error">
        {error || message}
      </p>
    </form>
  );
}

const Performance = React.memo(function Performance({ data, visible, dismiss, pixelZoom }: {pixelZoom:()=>void;data:Metrics|null;visible:boolean;dismiss:()=>void}) {
  // Keep native selects and PiP listeners mounted, but do not read storage
  // or reconcile graph points and diagnostics on every hidden status update.
  const [defaults] = useState(()=>({
    codec:readStreamPreference("codec"),
    quality:readStreamPreference("quality"),
    idleFps:readStreamPreference("idleFps"),
  }));
  const history = visible ? data?.history ?? [] : [];
  const latest=history.at(-1);
  const panel=useRef<HTMLElement>(null);
  useLayoutEffect(()=>{
    if (!visible || !panel.current) return;
    panel.current.scrollTop=0;
    const details=panel.current.querySelector("details");
    if (details) details.open=false;
  },[visible]);
  return (
    <aside ref={panel} id="metrics" hidden={!visible} aria-label="Performans"
      onKeyDown={e=>{if(e.key==="Escape"){e.stopPropagation();dismiss();document.getElementById("stats")?.focus({preventScroll:true});}}}>
      <div className="metricTitle">
        <div>Performans
          <div className="subtitle">
            {data?.codec ? <>{data.codec} <strong>{data.resolution}</strong></> : data?.status ?? "Bağlanıyor…"}
          </div>
        </div>
        <button id="dismiss" aria-label="Kapat" onClick={dismiss}>
          <X />
        </button>
      </div>
      <div className="streamSummary">
        <div><span>{data?.summary?.idle ? "Durgun ekran" : "Kare hızı"}</span><strong>{data?.summary?.fps ?? "—"}</strong> fps</div>
        <div><span>Veri hızı</span><strong>{data?.summary?.mbps ?? "—"}</strong> Mb/s</div>
        <div data-source={data?.summary?.source}>
          <span>Gidiş dönüş{data?.summary?.source && <small> · {data.summary.source}</small>}</span>
          <strong>{data?.summary?.rtt ?? "—"}</strong> ms
        </div>
      </div>
      <svg
        id="graph"
        viewBox="0 0 300 46"
        preserveAspectRatio="none"
        aria-label="Son 60 saniyede sunulan FPS"
      >
        <path
          d="M0 2h300M0 23h300M0 44h300"
          stroke="var(--line)"
          strokeDasharray="3 3"
        />
        {latest!==undefined && <circle cx="298" cy={44-Math.min(latest,60)*.7} r="2" fill="currentColor" />}
        <polyline
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinejoin="round"
          points={history
            .map((fps, i) =>
              [
                300 - (history.length - 1 - i) * 5,
                44 - Math.min(fps, 60) * 0.7,
              ].join(","),
            )
            .join(" ")}
        />
      </svg>
      <label className="quality">
        Codec tercihi
        <select id="codec" defaultValue={defaults.codec} onChange={event => {
          saveStreamPreference("codec", event.target.value);
          window.dispatchEvent(new Event("remote-codec-change"));
        }}>
          <option value="auto">Otomatik</option>
          <option value="h264">H.264 · AVC</option>
          <option value="h265">H.265 · Netlik öncelikli</option>
          <option value="hevc-low">H.265 · Düşük profil dahil</option>
        </select>
      </label>
      {data?.codecNote && <p className="codecNote">{data.codecNote}</p>}
      <label className="quality">
        Çözünürlük
        <select id="quality" defaultValue={defaults.quality} onChange={event => saveStreamPreference("quality", event.target.value)}>
          <option value="auto">Otomatik · ≤2048×1280</option>
          <option value="5">2048×1280</option>
          <option value="4">1600×1000</option>
          <option value="3">1280×800</option>
          <option value="1">1024×640</option>
          <option value="0">768×480</option>
        </select>
      </label>
      <label className="quality" style={{display: data?.idleFpsSupported ? undefined : "none"}}>
        Durgun FPS
        <select id="idleFps" defaultValue={defaults.idleFps} onChange={event => saveStreamPreference("idleFps", event.target.value)}>
          <option value="auto">Otomatik · 2–4 FPS</option>
          {[4,6,8,10].map(fps => <option key={fps} value={fps}>{fps} FPS</option>)}
        </select>
      </label>
      <div className="metricActions">
        <button id="pixelZoom" type="button" onClick={()=>{pixelZoom();dismiss();}}>
          <ZoomIn size={17}/>1:1 piksel
        </button>
        <button id="probe">
          <MousePointer2 size={16} />Tık gecikmesini ölç
        </button>
      </div>
      <PictureButton close={dismiss}/>
      <details>
        <summary>Teknik ayrıntılar</summary>
        <div id="numbers">
          {data?.rows?.map(([key, value]) => (
            <div key={key}>
              <span>{key} </span>
              <b>{value}</b>
              {"\n"}
            </div>
          ))}
        </div>
      </details>
    </aside>
  );
});

const actions: [string,LucideIcon,string][] = [
  ["keyboard", Keyboard, "Klavye"],
  ["right", Mouse, "Sağ tık"],
  ["drag", Move, "Sürükle"],
  ["precision", Crosshair, "Hassas"],
  ["zoom", ZoomIn, "2×"],
];
const keys: [string,React.ReactNode][] = [
  ["Backspace", <Delete />],
  ["Enter", <CornerDownLeft />],
  ["Tab", "Tab"],
  ["Escape", "Esc"],
  ["ArrowLeft", <ArrowLeft />],
  ["ArrowUp", <ArrowUp />],
  ["ArrowDown", <ArrowDown />],
  ["ArrowRight", <ArrowRight />],
];
function Fullscreen({onSuccess}:{onSuccess?:()=>void}) {
  const [active, setActive] = useState(Boolean(document.fullscreenElement));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const update = () => {
      setFailed(false);
      setActive(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);
  if (!document.fullscreenEnabled) return null;
  async function toggle() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
      onSuccess?.();
      document.getElementById("screen")?.focus({ preventScroll: true });
    } catch {
      setFailed(true);
    }
  }
  return (
    <button id="fullscreen" onClick={toggle} aria-pressed={active}>
      {active ? <Minimize /> : <Maximize />}
      <span>{active ? desktopLabels.leave : desktopLabels.enter}</span>
      {failed && <span role="status">{desktopLabels.failed}</span>}
    </button>
  );
}

function Surface({ connected, metrics, toggle, desktop }: {connected:boolean|null;metrics:boolean;toggle:()=>void;desktop:boolean}) {
  return (
    <section id="remote" hidden={!connected}>
      <div id="stage" className="stage">
        <span id="spaceCue" hidden aria-hidden="true" />
        <div id="viewport">
          <div id="screen" tabIndex={0} role="group" aria-label={desktopLabels.screen} aria-describedby="desktopHint">
            <video
              id="player"
              autoPlay
              muted
              playsInline
              {...{autoPictureInPicture:true}}
            />
            <canvas id="canvas" hidden />
            <canvas id="resumeFrame" hidden aria-hidden="true" />
          </div>
        </div>
        <span id="rightFeedback" aria-hidden="true" />
        <div id="aimLens" hidden aria-hidden="true"><canvas id="aimSample"/><span className="aimCross"/></div>
        <span id="aimMark" hidden aria-hidden="true" className="aimCross"/>
        <button id="releaseDrag" hidden type="button">
          Bırak
        </button>
        {metrics && <button className="closeMetrics" onClick={toggle} aria-label="Ölçümü kapat" />}
        <div id="frameWait" role="status" aria-live="polite">
          <span aria-hidden="true" />
          Görüntü bekleniyor…
        </div>
      </div>
      <div className="tools controls">
        {actions.map(([id, Icon, label]) => (
          <button id={id} key={id} {...(id==="precision"?{"aria-pressed":false,"aria-label":"Hassas tık","title":"Hassas tık"}:{})}>
            <Icon />
            <span id={id === "zoom" ? "zoomValue" : undefined}>{label}</span>
          </button>
        ))}
        {!desktop && <><Fullscreen />
        <button id="stats" aria-controls="metrics" aria-expanded={metrics} onClick={toggle}>
          <Activity />
          Ölçüm
        </button></>}
      </div>
      <div id="typing" hidden>
        <div id="draftWarning" role="alert" hidden>
          <span id="draftReason">Taslak korundu. Mac’teki alanı kontrol et.</span>
          <button id="finishDelete" type="button" hidden>Seçimi sil</button>
          <button id="confirmPaste" type="button" hidden>Mac’te doğru</button>
          <button id="copyDraft" type="button">Kopyala</button>
        </div>
        <div className="editorRow">
          <button id="privacy" aria-pressed="false" aria-label="Gizli yazım">
            <ShieldCheck />
          </button>
          <textarea
            aria-label="Mac’e yaz"
            rows={1}
            id="text"
            lang="tr"
            autoComplete="on"
            autoCorrect="on"
            autoCapitalize="off"
            spellCheck={true}
            placeholder="Mac’e yaz…"
          />
          <button
            id="pastePhone"
            aria-label="iPhone panosundan Mac’e yapıştır"
            onClick={() => window.dispatchEvent(new Event("paste-request"))}
          >
            <ClipboardPaste />
          </button>
          <button id="hideKeyboard" aria-label="Klavyeyi kapat">
            <KeyboardOff />
          </button>
        </div>
        <div className="tools">
          {keys.map(([key, label]) => (
            <button data-key={key} key={key} aria-label={key}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="bottom">
        <span id="desktopHint">{desktopLabels.hint}</span>
        <span id="hint">Dokun: tıkla · Basılı tut: sürükle · Kaydır: gez</span>
        <span id="feedback" aria-live="polite" />
      </div>
    </section>
  );
}
const Controls = React.memo(Surface);
function App() {
  const surface = useRef<ReturnType<typeof bindSurface>|null>(null);
  const [canRemember, allowRemember] = useState(false);
  const [connected, setConnected] = useState<boolean|null>(null),
    [message, setMessage] = useState(""),
    [metrics, setMetrics] = useState(false),
    [data, report] = useState<Metrics|null>(null);
  const status=data?.status || "Bağlanıyor…";
  const liveStatus=/^(RTC|WS) · (.+)$/.exec(status);
  const [desktop,setDesktop]=useState(false);
  const [menu,setMenu]=useState(false);
  const closeMenu=React.useCallback(()=>setMenu(false),[]);
  const dismiss=React.useCallback(()=>{setMetrics(false);setMenu(false);},[]);
  useLayoutEffect(()=>{
    const query=matchMedia("(min-width: 560px) and (hover: hover) and (pointer: fine)");
    function update() {
      setDesktop(query.matches);
      setMenu(false);
      document.body.classList.toggle("desktop",query.matches);
    }
    update();
    query.addEventListener("change",update);
    return ()=>{query.removeEventListener("change",update);document.body.classList.remove("desktop");};
  },[]);
  useEffect(()=>{
    if(!menu)return;
    const escape=(event:KeyboardEvent)=>{
      if(event.key==="Escape"){
        event.preventDefault(); event.stopPropagation();
        closeMenu();
        document.getElementById("desktopMenu")?.focus({preventScroll:true});
      }
    };
    document.addEventListener("keydown",escape,true);
    return ()=>document.removeEventListener("keydown",escape,true);
  },[menu,closeMenu]);
  // FPS changes should not rerender file transfer, audio or clipboard tools.
  const toolbar = React.useMemo(() => (
    <>
      <Tools
        surface={surface}
        closeStats={dismiss}
      />
      <FileTransfer closeStats={dismiss} />
      <Speaker connected={true} />
      <Microphone surface={surface} />
    </>
  ), [dismiss]);
  const toggle = React.useCallback(() => setMetrics((x) => !x), []);
  const dismissMetrics = React.useCallback(()=>setMetrics(false),[]);
  const pixelZoom = React.useCallback(()=>surface.current?.pixelZoom(),[]);
  useLayoutEffect(() => {
    surface.current = bindSurface();
    let retry:Timer|undefined;
    async function verify() {
      try {
        const r = await fetch("/api/status", {
          cache: "no-store",
          signal: AbortSignal.timeout(6000),
        });
        if (r.ok || r.status === 401) {
          setMessage("");
          allowRemember(r.headers.get("x-remember-device") === "1");
          setConnected(r.ok);
          return;
        }
      } catch {}
      setMessage("Bağlantı bekleniyor…");
      retry = setTimeout(verify, 1500);
    }
    // The no-store document already checked this cookie. WebSocket upgrades
    // still verify it independently, including revocations during page load.
    if (document.documentElement.dataset.session==="active") {
      allowRemember(document.documentElement.dataset.remember==="1");
      setConnected(true);
    }
    else verify();
    return () => clearTimeout(retry);
  }, []);
  function end(error = "") {
    surface.current?.reset();
    closeMenu();
    setConnected(false);
    setMetrics(false);
    report(null);
    setMessage(error);
  }
  async function logout() {
    surface.current?.forgetView?.();
    end();
    try {
      await post("logout", {});
    } catch {
      setMessage("Sunucuda oturum kapatılamadı.");
    }
  }
  useEffect(() => {
    if (!connected || !surface.current) return;
    return followSession({
      open: surface.current.open,
      report,
      end,
      dismiss: () => setMetrics(false),
    });
  }, [connected]);
  return (
    <>
      {connected && desktop && <>
        <button id="desktopMenu" aria-label="Mac denetimleri" title="Mac denetimleri" aria-expanded={menu}
          aria-controls="panelHeader" onClick={()=>{setMetrics(false);setMenu(!menu);}}>
          <ChevronDown size={18}/>
        </button>
        {menu && <div className="menuDismiss" onClick={closeMenu}/>}
      </>}
      <header id="panelHeader" className={menu?"menuOpen":undefined}>
        <Monitor size={20} role="img" aria-label="Remote Screen">
          <title>Remote Screen</title>
        </Monitor>
        {connected && (
          <>
            <span id="status" data-live={!!liveStatus}>
              {liveStatus ? <span>{liveStatus[1]}<span className="separator"> · </span><span className="rate">{liveStatus[2]}</span></span> : status}
            </span>
            {desktop && <>
              <Fullscreen onSuccess={closeMenu}/>
              <button id="desktopZoom" onClick={()=>{
                document.getElementById("zoom")?.click();
                closeMenu();
                document.getElementById("screen")?.focus({preventScroll:true});
              }}>
                <ZoomIn size={18}/><span>2× yakınlaştır</span><span>Ekrana sığdır</span>
              </button>
              <button id="stats" aria-controls="metrics" aria-expanded={metrics}
                onClick={()=>{closeMenu();toggle();}}>
                <Activity size={18}/>Performans ve görüntü
              </button>
            </>}
            {toolbar}
            <button id="logout" onClick={logout} aria-label="Çıkış">
              <LogOut size={19} />
            </button>
          </>
        )}
      </header>
      <div id="transferNotice"/>
      <div id="updateNotice" role="status" hidden>
        <span>Panel güncellendi.</span>
        <button type="button" onClick={()=>location.reload()}>Yenile</button>
        <button type="button" aria-label="Daha sonra" onClick={e=>{e.currentTarget.parentElement!.hidden=true;}}>
          <X size={17}/>
        </button>
      </div>
      <main>
        {connected === null && (
          <div className="checking" role="status">
            <Monitor size={24} />
            {message || "Oturum kontrol ediliyor…"}
          </div>
        )}
        {connected === false && (
          <Login
            canRemember={canRemember}
            message={message}
            onSuccess={() => setConnected(true)}
          />
        )}
        <Controls connected={connected} metrics={metrics} toggle={toggle} desktop={desktop} />
        <Performance
          data={metrics ? data : null}
          visible={metrics}
          pixelZoom={pixelZoom}
          dismiss={dismissMetrics}
        />
      </main>
    </>
  );
}
const root=document.getElementById("root");
if(root)createRoot(root).render(<App />);
