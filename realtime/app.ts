import { visibleRegion } from "./streamFocus.ts";
import { decodeControlMessage } from "./controlWire.ts";
import type { CaptureStats } from "./controlWire.ts";
import type { PanelElements, Timer, Cursor, Metrics, Report, Failure, Connection, Preferences } from "./panelTypes.ts";
import { finite, isRecord, messageOf } from "./panelTypes.ts";
import type { FieldRect, Point } from "./fieldKeyboard.ts";
import type { InputCommand } from "./desktop.ts";
type Geometry = {left:number;top:number;width:number;height:number};
type Mode = "tap"|"right"|"drag";
type Gesture = {id:number;type:string;mode:Mode;geometry:Geometry;point:Point;current?:Point|undefined;x:number;y:number;downAt:number;sentAt:number;sentX:number;sentY:number;zoom:boolean;scrolling:boolean;scrollHistory?:{x:number;y:number;at:number}[]|undefined;scrollBlocked?:boolean|undefined;dragging?:boolean|undefined;moved?:boolean|undefined;hold?:Timer|null|undefined;canPan?:boolean|undefined;pan?:boolean|undefined;keepAlive?:Timer|undefined;fieldProbeID?:number|undefined;probedFieldType?:number|undefined;probedFieldRect?:FieldRect|undefined;precision?:boolean|undefined;aimLocked?:boolean;aimBounds?:Geometry;wordAnchor?:Point;horizontal?:boolean|undefined;kind?:string|undefined};
type Pair = {distance:number;mid:Cursor};
type Pinch = {triggered?:boolean|undefined;moved:boolean;aimed:Gesture|null;start:Cursor;prev:Cursor;started:number;first:Point[];sentAt:number;distance:number;scale:number;anchor:Point|null;kind?:string|undefined;horizontal?:boolean|undefined};
type SpaceSwipe = {count:number;start:Cursor;native:boolean;lifting?:boolean|undefined;key?:string|null|undefined};
type Previous = {time:number;frames:number;bytes:number|undefined;drops:number;total?:number|undefined;count?:number|undefined;lost?:number|undefined;received?:number|undefined;emitted?:number|undefined;jitterTotal?:number|undefined;seq?:number|undefined;sourceTime?:number|undefined};
type FieldMessage={fieldType?:number|undefined;fieldTap?:number|undefined;fieldProbe?:number|undefined;fieldRect?:unknown};
import { desktopKey, desktopMotion } from "./desktop.ts";
import { AutoKeyboardState, fieldContains, targetForTouch, validFieldRect } from "./fieldKeyboard.ts";
import { AdaptiveQuality, IdlePresentation, RelativeDelay, positiveDelta } from "./adaptive.ts";
import { DecoderPolicy } from "./decoderPolicy.ts";
import { RtcRetryPolicy } from "./rtcPolicy.ts";
import { preferInputChannel, InputRouteFence, InputEcho, selectedIcePair, icePath, roundTrip } from "./inputRoute.ts";
import { LatencyTrace } from "./latencyTrace.ts";
import type { FrameLatencyMetadata } from "./latencyTrace.ts";
import { streamPreference, wantsHevc } from "./streamPreference.ts";
export async function post(path: string, data: unknown, signal?: AbortSignal) {
  const res = await fetch("/api/" + path, {
    method: "POST",
    ...(signal ? {signal} : {}),
    headers: { "Content-Type": "application/json", "X-Remote-Intent": "1" },
    body: JSON.stringify(data),
    credentials: "same-origin",
    cache: "no-store",
  });
  if (res.status === 401) throw Error("Parola yanlış");
  if (res.status === 429) throw Error("Çok fazla deneme. Bir dakika bekle.");
  if (!res.ok) {const error:unknown=await res.json().catch(()=>({})); throw Error(isRecord(error)&&typeof error.error==="string"?error.error:"Bağlantı hatası");}
  const result:unknown=await res.json();return result;
}
("use strict");
// Even a static desktop sends at least two frames/sec. A working control
// heartbeat alone cannot prove that capture or presentation is still alive.
export function frameRecovery(ageMs:number, repairing:boolean) {
  if (!Number.isFinite(ageMs) || ageMs < 1200) return "none";
  if (!repairing) return "refresh";
  return ageMs >= 3500 ? "reconnect" : "none";
}
export function bindSurface() {
  const $ = <K extends keyof PanelElements>(id: K): PanelElements[K] => {
    const node=document.getElementById(String(id));
    if (!node) throw new Error("Eksik panel öğesi: "+String(id));
    // React Surface/Performance her öğeyi sabit etiket ve ID ile oluşturur.
    return node as PanelElements[K];
  };
  let mode:Mode = "tap",
    last = { x: 0.5, y: 0.5 },
    composing = false,
    updateFocus = () => {},
    requestSharp = () => {};
  let tipTimer: Timer | undefined;
  function feedback(msg:string) {
    $("feedback").textContent = msg;
    clearTimeout(tipTimer);
    tipTimer = setTimeout(() => {
      $("feedback").textContent = "";
    }, 4000);
  }
  let live: Connection | null = null,
    fields: FieldRect[] = [],
    fieldsAt = 0,
    tapID = 0,
    tappedAt = 0,
    trustedTap = -Infinity;
  const autoKeyboard = new AutoKeyboardState();
  let autoKeyboardTimer:Timer|undefined, autoDismissTimer:Timer|undefined, fieldProbeSupported=false, fieldProbeID=0, confirmedField:{rect:FieldRect;at:number}|null=null;
  function underTapPoint(r:unknown,p:Point|null|undefined) { return fieldContains(r,p); }
  const traceKeyboard=(event:string)=>live?.traceKeyboard?.(event);
  function focusField(type:number|undefined, gesture=true, id=tapID) {
    if (type!==1&&type!==2) return;
    if (type===2 && (!privateMode || automaticPrivacyTap !== null)) {
      if (!privateMode) togglePrivacy();
      automaticPrivacyTap = id;
    } else if (type===1 && !gesture && automaticPrivacyTap !== null && id !== automaticPrivacyTap) {
      // Leave automatic privacy only after a different tap on a confirmed
      // normal field. Never disable the user's own shield setting.
      togglePrivacy();
    }
    if (!mobileKeyboard()) { if (!keyboardOpen()) toggleTyping(true); return; }
    if (keyboardOpen()) { if (gesture) refocus(); return; }
    if (autoKeyboard.state==="pending" && autoKeyboard.tap===id) return;
    cancelKeyboardClosing();
    clearTimeout(autoKeyboardTimer);
    autoKeyboard.begin(id);
    traceKeyboard(gesture?"pending_mapped":"pending_late");
    $("typing").hidden=false;
    document.body.classList.toggle("keyboard-pending",true);
    $("keyboard").classList.toggle("active",false);
    $("keyboard").setAttribute?.("aria-pressed","false");
    resetTextBuffer();
    editor.focus({preventScroll:true});
    if (softwareKeyboardVisible()) confirmAutoKeyboard();
    else autoKeyboardTimer=setTimeout(()=>expireAutoKeyboard(id),900);
  }
  function confirmAutoKeyboard(typed=false) {
    if (document.activeElement!==editor || (!typed && !softwareKeyboardVisible()) || !autoKeyboard.visible()) return;
    traceKeyboard("visible");
    clearTimeout(autoKeyboardTimer);
    document.body.classList.toggle("keyboard-pending",false);
    document.body.classList.toggle("typing-open",true);
    $("keyboard").classList.toggle("active",true);
    $("keyboard").setAttribute?.("aria-pressed","true");
  }
  function expireAutoKeyboard(id:number) {
    if (autoKeyboard.expire(id)) {traceKeyboard("timeout");toggleTyping(false);}
  }
  function receiveFieldProbe(m:FieldMessage) {
    if (!gesture || gesture.fieldProbeID!==m.fieldProbe || m.fieldType!==0&&m.fieldType!==1&&m.fieldType!==2) return;
    if (m.fieldType===0) {gesture.probedFieldType=0;gesture.probedFieldRect=undefined;}
    else if (validFieldRect(m.fieldRect) && underTapPoint(m.fieldRect,gesture.point)) {
      gesture.probedFieldType=m.fieldType;gesture.probedFieldRect=m.fieldRect;
    }
  }
  function receiveFieldTap(m:FieldMessage) {
    if (m.fieldType===0) {
      confirmedField=null;
      if (m.fieldTap!==undefined && autoKeyboard.reject(m.fieldTap)) {traceKeyboard("blocked_pending");toggleTyping(false);}
      else if(autoKeyboard.tap===m.fieldTap && autoKeyboard.state==="open") traceKeyboard("ignored_late_block");
      return;
    }
    if (m.fieldType!==1&&m.fieldType!==2) return;
    if (validFieldRect(m.fieldRect)) confirmedField={rect:m.fieldRect,at:performance.now()};
    focusField(m.fieldType,false,m.fieldTap);
  }
  const player = $("player"),
    canvas = $("canvas"),
    screenBox = $("screen");
  armPictureInPicture();
  function pictureInPictureOpen() {
    return !!(
      player &&
      (document.pictureInPictureElement === player ||
        player.webkitPresentationMode === "picture-in-picture")
    );
  }
  function armPictureInPicture() {
    player.disablePictureInPicture = false;
    player.autoPictureInPicture = true;
    player.setAttribute?.("autopictureinpicture", "");
    player.muted = true;
    player.playsInline = true;
    if (player.paused) player.play().catch(() => {});
  }
  // Retain only geometry, never pixels or typed text, across a mobile reload.
  const MAX_ZOOM = 10;
  let priorTap: {time:number;point:Point;type:string}|null = null;
  let hevcFailed = false, rtcPolicy = new RtcRetryPolicy(), previousCodecPreference:string|undefined;
  const hevcCodec = "hev1.1.6.L153.B0";
  const viewKey = "rs-resume-view";
  // Keep the user's chosen center separate from transient Safari layout.
  // A keyboard or address-bar resize can clamp scrollTop before pagehide.
  let viewCenter:Point|null = null;
  let viewEnabled = false;
  let lastViewWrite = -Infinity;
  function recordCenter() {
    // Geçici klavye ölçeği kullanıcının seçtiği görünümü değiştirmez.
    if (restoreZoom !== undefined) return;
    if (zoomScale <= 1) {
      viewCenter = null;
      rememberView();
      return;
    }
    const r = $("viewport").getBoundingClientRect();
    if (!r.width || !r.height) return;
    const center = norm(
      {
        clientX: r.left + r.width / 2,
        clientY: r.top + r.height / 2,
      },
      true,
    );
    if (!center) return;
    viewCenter = center;
    rememberView(false);
  }
  function clearStoredView() {
    for (const name of (["sessionStorage", "localStorage"] as const)) {
      try { globalThis[name]?.removeItem(viewKey); } catch {}
    }
  }
  function readStoredView() {
    // Aynı sekmenin konumu öncelikli; yeni sekme cihazdaki son konumu alır.
    for (const name of (["sessionStorage", "localStorage"] as const)) {
      try {
        const storage = globalThis[name];
        const view:unknown = JSON.parse(storage?.getItem(viewKey) ?? "null");
        if (isRecord(view) && finite(view.scale) && view.scale > 1 && view.scale <= MAX_ZOOM && isRecord(view.anchor) &&
          finite(view.anchor.x) && finite(view.anchor.y) && view.anchor.x>=0 && view.anchor.x<=1 && view.anchor.y>=0 && view.anchor.y<=1) return {scale:view.scale,anchor:{x:view.anchor.x,y:view.anchor.y}};
        if (view) storage?.removeItem(viewKey);
      } catch {}
    }
    return null;
  }
  function rememberView(force = true) {
    if (!viewEnabled || !screenBox.naturalWidth || !screenBox.naturalHeight) return;
    const anchor = viewCenter;
    const scale = restoreZoom ?? zoomScale;
    if (scale <= 1) {
      clearStoredView();
      lastViewWrite = -Infinity;
    } else if (anchor && (force || performance.now() - lastViewWrite >= 120)) {
      const value = JSON.stringify({ anchor, scale });
      // Görüntü veya oturum sırrı saklanmaz; yalnızca oran ve konum.
      for (const name of (["sessionStorage", "localStorage"] as const)) {
        try { globalThis[name]?.setItem(viewKey, value); } catch {}
      }
      lastViewWrite = performance.now();
    }
  }
  function dimensions(w:number, h:number) {
    if (
      !w ||
      !h ||
      (screenBox.naturalWidth === w && screenBox.naturalHeight === h)
    )
      return;
    const first = !screenBox.naturalWidth;
    screenBox.naturalWidth = w;
    screenBox.naturalHeight = h;
    fitKeyboardFrame();
    if (first) {
      viewEnabled = true;
      lastViewWrite = -Infinity;
      const view = readStoredView();
      if (view) {
        viewCenter = view.anchor;
        zoomScale = view.scale;
      }
    }
    if (zoomScale > 1) applyZoom(zoomScale, null, viewCenter);
  }
  // Multiline text uses the ordered clipboard path. A Unicode key event for
  // a control character can be interpreted as Return by the receiving app.
  const unsafeKeystroke = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;
  function send(data:InputCommand) {
    if ((data.kind === "text" || data.kind === "edit") && data.text && unsafeKeystroke.test(data.text))
      return false;
    return live ? live.input(data) : false;
  }
  const prefs: Preferences = {
    horizontal: "spaces",
    vertical: "windows",
    gestureVersion: 4,
    speed: 2.5,
    natural: true,
    autoMic: false,
  };
  function preference(key:string, value:unknown, save=true) {
    if (key==="horizontal" && typeof value==="string" && ["history","spaces","scroll"].includes(value)) prefs.horizontal=value;
    else if (key==="vertical" && typeof value==="string" && ["windows","scroll"].includes(value)) prefs.vertical=value;
    else if (key==="speed" && finite(value) && value>=0.2 && value<=3.5) prefs.speed=value;
    else if (key==="natural" && typeof value==="boolean") prefs.natural=value;
    else if (key==="autoMic" && typeof value==="boolean") prefs.autoMic=value;
    else return;
    if(save && key==="autoMic"&&!value)window.dispatchEvent(new Event("auto-mic-off"));
    if(save) try {localStorage.setItem("trackpad",JSON.stringify(prefs));}catch{}
  }
  try {
    const parsed:unknown=JSON.parse(localStorage.getItem("trackpad")||"{}");
    const saved=isRecord(parsed)?parsed:{};
    // Older builds saved the default pair even for unrelated speed changes.
    if (
      !saved.gestureVersion &&
      saved.horizontal === "scroll" &&
      saved.vertical === "scroll"
    ) {
      delete saved.horizontal;
      delete saved.vertical;
    }
    // Önceki sürümün varsayılanını değiştir; özel hassasiyeti koru.
    if ((!finite(saved.gestureVersion) || saved.gestureVersion < 4) && (saved.speed === 0.8 || saved.speed === 1.8)) {
      saved.speed = prefs.speed;
      try { localStorage.setItem("trackpad", JSON.stringify({...saved, gestureVersion:4})); } catch {}
    }
    for (const [key, val] of Object.entries(saved)) preference(key, val, false);
  } catch {}
  const sensitivity = () => prefs.speed * (prefs.natural ? 1 : -1);
  function shortcut(key:string) {
    if (send({ kind: "shortcut", key }) !== false) fieldChanged();
  }
  const frameWait = $("frameWait");
  // A single in-memory frame, scoped to the still-open authenticated stream.
  // Never put screen content into a URL, storage, the network or the clipboard.
  const still = $("resumeFrame") as HTMLCanvasElement;
  // iOS can retire the decoded surface before visibilitychange. Sample
  // presented frames while visible, never read back pixels on every frame.
  let cachedAt = -Infinity, expiry:Timer|undefined;
  function clearStill() {
    clearTimeout(expiry);
    cachedAt=-Infinity;
    still.hidden=true;
    still.width=still.height=0;
    frameWait.classList.toggle("refreshing",false);
  }
  function cacheFrame(force=false, idle=false) {
    if (!still.hidden || !frameWait.hidden || !screenBox.naturalWidth || document.hidden) return;
    if (!force && performance.now()-cachedAt < (idle ? 4000 : navigator.maxTouchPoints ? 800 : 2000)) return;
    const source=canvas.hidden?player:canvas;
    const width=canvas.hidden?player.videoWidth:canvas.width;
    const height=canvas.hidden?player.videoHeight:canvas.height;
    if (!width || !height || (canvas.hidden && player.readyState<2)) return;
    try {
      const scale=Math.min(1,1024/Math.max(width,height));
      const w=Math.round(width*scale),h=Math.round(height*scale);
      if (still.width!==w || still.height!==h) {
        cachedAt=-Infinity;
        still.width=w;still.height=h;
      }
      const ctx=still.getContext("2d",{alpha:false});
      if (!ctx) return;
      ctx.drawImage(source,0,0,w,h);
      cachedAt=performance.now();
    } catch { /* Keep the previous usable frame. */ }
  }
  function saveStill() {
    if (!still.hidden) return;
    if (!Number.isFinite(cachedAt)) cacheFrame(true);
    if (!Number.isFinite(cachedAt)) return;
    still.hidden=false;
    frameWait.hidden=false;
    frameWait.classList.toggle("refreshing",true);
    expiry=setTimeout(clearStill,45000);
  }
  function reset(preserveStill=false, reconnecting=false) {
    // The preview can expire independently of the open editor. Do not use
    // its visibility to decide whether to discard a user's typing.
    const retainEditor = reconnecting && keyboardOpen() && !privateMode;
    if (retainEditor) pauseTyping(true);
    if (!preserveStill) clearStill();
    cancelFling();
    motion.cancel();
    endSpaceSwipe(false);
    priorTap = null;
    dropSelection(false);
    clearInterval(gesture?.keepAlive);
    clearHold(gesture);
    hideAim();
    frameWait.hidden = false;
    if (!preserveStill) screenBox.naturalWidth = screenBox.naturalHeight = 0;
    pointers.clear();
    pinch = gesture = null;
    touchPairState = null;
    blockSingle = false;
    fields = [];
    confirmedField=null;fieldProbeSupported=false;editAckSupported=false;pasteAckSupported=false;
    boardPasteSupported = false;
    pendingBoard?.finish(false);
    clearTimeout(autoKeyboardTimer);clearTimeout(autoDismissTimer);autoKeyboard.clear();
    document.body.classList.toggle("keyboard-pending",false);
    trustedTap = -Infinity;
    cancelKeyboardClosing();
    tapID++;
    // Keep the preview at the same scale and scroll offset through reconnect.
    if (preserveStill && restoreZoom !== undefined) applyZoom(restoreZoom, null, viewCenter);
    restoreZoom = undefined;
    if (!preserveStill) {
      viewCenter = null;
      viewEnabled = false;
      lastViewWrite = -Infinity;
      zoomScale = 1;
      screenBox.style.width = screenBox.style.height = "";
      $("viewport").classList.remove("zoom");
      $("zoom").classList.remove("active");
      $("zoomValue").textContent = "2×";
    }
    setMode(mode);
    if (!preserveStill) document.body.classList.remove("connected");
    document.body.classList.remove("immersive");
    if (retainEditor) return;
    document.body.classList.remove("typing-open");
    $("typing").hidden = true;
    $("keyboard").classList.remove("active");
    $("keyboard").setAttribute?.("aria-pressed","false");
    $("text").blur();
    resetTextBuffer();
  }
  function forgetView() {
    clearStill();
    viewEnabled = false;
    viewCenter = null;
    clearStoredView();
  }
  function open(report:Report, fail:Failure, hideMetrics:()=>void) {
    const current=connect(report, fail, hideMetrics);
    live=current;
    const dispose = (preserveView=false) => {
      if(live===current){
        if(preserveView&&screenBox.naturalWidth){rememberView();saveStill();}
      }
      current.close();
      if(live===current){live=null;reset(preserveView && !still.hidden, preserveView);}
    };
    dispose.suspend = current.suspend;
    dispose.wake = current.wake;
    return dispose;
  }
  function connect(report:Report, onError:Failure, hideMetrics:()=>void):Connection {
    const codecPreference = streamPreference("codec", $("codec")?.value);
    if (codecPreference !== previousCodecPreference) {
      rtcPolicy = new RtcRetryPolicy();
      hevcFailed = false;
      previousCodecPreference = codecPreference;
    }
    rtcPolicy ??= new RtcRetryPolicy();
    rtcPolicy.start();
    const url =
      (location.protocol === "https:" ? "wss://" : "ws://") + location.host;
    // One monotonic clock, no device timestamps or screen contents.
    const openedAt = performance.now();
    let policyAt:number|undefined, answerAt:number|undefined, firstFrameAt:number|undefined;
    let returningAt:number|undefined, returnMs:number|undefined;
    let firstRelayMs:number|undefined, iceConnectedMs:number|undefined;
    const control = new WebSocket(url + "/control");
    let lastReply = performance.now();
    let rtcOnly = false, wsOnly = false,
      rtcReady = false;
    const routeFence=new InputRouteFence(),inputEcho=new InputEcho(),latencyTrace=new LatencyTrace();
    let latencyTraceSupported=false;
    let inputFenceSupported=false,mediaIcePath:string|undefined,dcIcePath:string|undefined,lastInputAttempt=-Infinity;
    let frameDeadline:Timer|undefined, refreshTimer:Timer|undefined, permissionPending = false;
    function awaitFrame(ms:number, refreshAfter=still.hidden ? 1200 : 250) {
      pauseTyping();
      frameWait.hidden = false;
      clearTimeout(frameDeadline);
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        if (!closed && !suspended && !frameWait.hidden) signal({ idr: true });
      }, refreshAfter);
      frameDeadline = setTimeout(() => fail("Görüntü alınamadı", true), permissionPending ? Math.max(ms, 35000) : ms);
    }
    awaitFrame(15000);
    let channel:RTCDataChannel|undefined,
      route:RTCDataChannel|WebSocket|undefined,
      pc:RTCPeerConnection|undefined,
      video:WebSocket|null|undefined,
      decoder:VideoDecoder|null|undefined,
      timeout:Timer|undefined,
      callback:number|undefined,
      closed = false,
      repairing = false;
    let lastPresentation=performance.now(), evidenceGeneration=0;
    let frames = 0,
      bytes = 0,
      drops = 0,
      decode:number|undefined,
      stats:CaptureStats|undefined,
      rtt:number|undefined,
      mediaRTT:number|undefined,
      inputMs:number|undefined,
      probe:{point:Point;color:Uint8ClampedArray;start:number}|null = null,
      armed = false,
      submitted = new Map<number,number>();
    const adaptive = new AdaptiveQuality();
    const idlePresentation = new IdlePresentation();
    const relativeDelay = new RelativeDelay();
    const decoderPolicy = new DecoderPolicy();
    let wsHardwarePreference:boolean|undefined;
    let queueLag:number|undefined, lastArrival:number|undefined, lastWsIdle:boolean|undefined, jitterMs:number|undefined, decoderInfo:string|undefined, trackId:string|undefined, pairId:string|undefined;
    let hevcActive = false, hevcTimer:Timer|undefined;
    let answerReady:Promise<void>|undefined;
    let rtcHevcAttempted = false, rtcFallbackPending = false, rtcAvailable = false;
    let rtcCodec:string|undefined, inboundRtcCodec:string|undefined, rtcHevcLevel:number|undefined;
    let displayPixels:string|undefined, detailFallback=false;
    let idleFpsSupported = false, idleFpsApplied = 4;
    let previous:Previous = { time: performance.now(), frames, bytes, drops };
    let sentLevel=5, sentBudget=100;
    let focusSupported=false, focusSent=false, focusTimer:Timer|undefined;
    const viewport=$("viewport");
    function focusChanged() {
      clearTimeout(focusTimer);
      // Restore full detail as soon as a pan begins. Reapply only after
      // layout settles, never measure DOM geometry inside the gesture loop.
      if (focusSent && signal({focus:false})) focusSent=false;
      if (!focusSupported || closed || document.hidden || pictureInPictureOpen() ||
          zoomScale<1.5 || sentBudget===100) return;
      focusTimer=setTimeout(()=>{
        if (closed || document.hidden || pictureInPictureOpen() || suspended || !rtcReady ||
            video || zoomScale<1.5 || sentBudget===100) return;
        const focus=visibleRegion(imageGeometry(),viewport.getBoundingClientRect());
        if (focus && signal({focus})) focusSent=true;
      },180);
    }
    updateFocus=focusChanged;
    viewport.addEventListener("scroll",focusChanged,{passive:true});
    document.addEventListener("visibilitychange",focusChanged);
    const pipEvents=["enterpictureinpicture","leavepictureinpicture","webkitpresentationmodechanged"];
    for (const event of pipEvents) player.addEventListener(event,focusChanged);
    function applyQuality(change:{budget?:number;level?:number}|null) {
      if (!change) return;
      // An upward resize must carry the lower budget into encoder creation.
      if (change.budget != null && change.budget !== sentBudget) {
        const switchFocus=(sentBudget===100)!==(change.budget===100);
        sentBudget=change.budget;
        signal({budget:sentBudget});
        if(switchFocus) focusChanged();
      }
      if (change.level != null && change.level !== sentLevel) {
        sentLevel=change.level;
        signal({level:sentLevel});
      }
    }
    function resetEvidence() {
      evidenceGeneration++;
      lastPresentation=performance.now();
      adaptive.resetEvidence();
      idlePresentation.reset();
      relativeDelay.reset();
      queueLag=lastArrival=lastWsIdle=jitterMs=mediaRTT=decoderInfo=trackId=pairId=inboundRtcCodec=undefined;
      mediaIcePath=dcIcePath=undefined;
      quietReports=0;
      lastInboundAt=undefined;
      previous={time:performance.now(),frames,bytes,drops};
    }
    requestSharp = () => {
      if ($("quality")?.value === "auto")
        applyQuality(adaptive.sharp(performance.now()));
    };
    function signal(data:Record<string,unknown>) {
      if (control.readyState !== 1 || closed) return false;
      try { control.send(JSON.stringify(data)); return true; }
      catch { fail("Bağlantı kesildi. Yeniden bağlan.", true); return false; }
    }
    function close() {
      if (closed) return;
      closed = true;
      routeFence.cancel();inputEcho.reset();latencyTrace.clear();
      window.dispatchEvent(new Event("remote-disconnect"));
      screenBox.removeEventListener("pointerdown", resume);
      clearTimeout(focusTimer);
      viewport.removeEventListener("scroll",focusChanged);
      document.removeEventListener("visibilitychange",focusChanged);
      for (const event of pipEvents) player.removeEventListener(event,focusChanged);
      updateFocus = () => {};
      requestSharp = () => {};
      clearInterval(timer);
      clearTimeout(qualityTimer);
      clearTimeout(hevcTimer);
      clearTimeout(watchdog);
      clearTimeout(timeout);
      control.onopen = control.onmessage = control.onclose = null;
      if (channel) channel.onopen = channel.onmessage = channel.onclose = null;
      if (pc) pc.ontrack = pc.onconnectionstatechange = pc.oniceconnectionstatechange = pc.onicecandidate = null;
      control.close();
      clearTimeout(frameDeadline);
      clearTimeout(refreshTimer);
      stopPreview();
      pc?.close();
      if (decoder?.state === "configured") decoder.close();
      if (callback!==undefined) player.cancelVideoFrameCallback(callback);
      if ($("probe").onclick===armProbe) $("probe").onclick=null;
      if (quality.onchange===qualityChanged) quality.onchange=null;
      if (idleFps?.onchange===sendIdleFps) idleFps.onchange=null;
      player.srcObject = null;
      canvas.width = 0;
      canvas.hidden = true;
      player.hidden = false;
    }
    function fail(message:string, temporary = false) {
      if (closed) return;
      onError(message, temporary);
    }
    control.onclose = () => fail("Bağlantı kesildi. Yeniden bağlan.", true);
    let probeCtx:CanvasRenderingContext2D|null=null;
    const history: number[] = [];
    let historyFrames=0, historyTime=performance.now();
    function pixel(point:Point) {
      const ctx = probeCtx;
      if(!ctx)return new Uint8ClampedArray(4);
      const source = video ? canvas : player;
      ctx.drawImage(
        source,
        Math.floor(point.x * screenBox.naturalWidth) +
          (point.x < 0.9 ? 24 : -24),
        Math.floor(point.y * screenBox.naturalHeight) - 3,
        7,
        7,
        0,
        0,
        1,
        1,
      );
      return ctx.getImageData(0, 0, 1, 1).data;
    }
    $("probe").onclick = armProbe;
    function armProbe() {
      if (!probeCtx) {
        const sample=document.createElement("canvas");
        sample.width=sample.height=1;
        probeCtx=sample.getContext("2d",{willReadFrequently:true});
      }
      armed = true;
      latencyTrace.clear();
      hideMetrics();
      setMode(mode);
      feedback("Rengi değişen bir hedefe dokun");
    }
    function quietInput(){return !document.hidden&&!suspended&&!pointers.size&&!gesture&&!selection&&flingTimer===null&&!composing&&!virtualDeleteHeld&&!physicalKeys.size&&performance.now()-lastInputAttempt>=120;}
    function preferChannel(){
      const now=performance.now();
      return preferInputChannel(now-lastReply<=3500 ? rtt : undefined,inputEcho.value(now));
    }
    function tryInputUpgrade(){
      if(!inputFenceSupported||closed||wsOnly||rtcFallbackPending||route!==control||channel?.readyState!=="open"||!quietInput()||inputEcho.value(performance.now())===undefined||control.bufferedAmount>2048||channel.bufferedAmount>2048)return;
      if(!preferChannel())return;
      const id=routeFence.begin(performance.now());
      if(id!==undefined&&!signal({inputBarrier:id}))routeFence.cancel();
    }
    function pingInput(){
      if(!inputFenceSupported||closed||suspended||wsOnly||channel?.readyState!=="open"||channel.bufferedAmount>2048)return;
      const id=inputEcho.begin(performance.now());
      if(id!==undefined)try{channel.send(JSON.stringify({inputPing:id}));}catch{inputEcho.reset();}
    }
    function input(data:InputCommand) {
      lastInputAttempt=performance.now();
      if (
        closed || suspended || document.hidden ||
        (!video && pc?.connectionState !== "connected" &&
          !(pc?.connectionState === "disconnected" && performance.now()-lastPresentation < 1200 &&
            (route === control || channel?.readyState === "open"))) ||
        control.readyState !== 1 ||
        !frameWait.hidden ||
        !frames ||
        control.bufferedAmount > (pendingBoard ? 65536 : 32768)
      ) {
        feedback("Bağlantı hazır değil");
        return false;
      }
      if (armed && data.kind === "tap") {
        armed = false;
        inputMs = undefined;
        if (finite(data.x)&&finite(data.y)) {
          const point={x:data.x,y:data.y},color=pixel(point),start=performance.now();
          probe={point,color,start};
          if(latencyTraceSupported) data={...data,latencyProbe:latencyTrace.begin(start)};
        }
      }
      // Keep one ordered path for the entire gesture and keyboard sequence.
      route ??= channel?.readyState === "open" && preferChannel() ? channel : control;
      if(route===control)routeFence.cancel();
      if (route.readyState !== "open" && route.readyState !== 1) {
        fail("Giriş bağlantısı kesildi", true);
        return false;
      }
      if (
        route.bufferedAmount > 2048 &&
        (data.kind === "dragMove" || data.kind === "scroll" || data.kind === "move")
      )
        return false;
      if (route.bufferedAmount > (pendingBoard && data.kind !== "boardPaste" ? 51200 : 16384)) {
        fail("Giriş kuyruğu doldu", true);
        return false;
      }
      try {
        const packet = JSON.stringify(data);
        if (data.kind === "boardPaste" && route === channel && pc?.sctp?.maxMessageSize &&
            new Blob([packet]).size > pc.sctp.maxMessageSize) return false;
        route.send(packet);
        return true;
      } catch {
        fail("Giriş bağlantısı kesildi", true);
        return false;
      }
    }
    function presented(display:number,meta?:FrameLatencyMetadata) {
      if (closed || suspended || document.hidden) return;
      if (!still.hidden) clearStill();
      if (!frameWait.hidden) {
        const now=performance.now();
        firstFrameAt ??= now;
        if (returningAt!==undefined) {
          returnMs=now-returningAt;
          returningAt=undefined;
        }
        frameWait.classList.toggle("refreshing",false);
        permissionPending = false;
        frameWait.hidden = true;
        window.dispatchEvent(new Event("remote-ready"));
        clearTimeout(refreshTimer);
        clearTimeout(frameDeadline);
        report({ status: video ? "WS · Bağlı" : "RTC · Bağlı", presented: true });
      }
      repairing=false;
      if (typingPaused) resumeTyping();
      const idle=(video ? lastWsIdle : stats?.idle)===true &&
        performance.now()-lastInputAttempt>1500 && performance.now()-lastReply<2000;
      cacheFrame(false,idle);
      if (gesture?.precision && aimContact && performance.now()-lastLensPaint >= 65)
        scheduleAim(gesture);
      frames++;
      lastPresentation=performance.now();
      if (!probe) return;
      const currentProbe=probe;
      const color = pixel(currentProbe.point);
      if (display - probe.start > 2000) {
        probe = null;
        latencyTrace.clear();
        feedback("Değişim algılanmadı");
      } else if (
        display > probe.start &&
        [0, 1, 2].some((i) => Math.abs((color[i]??0) - (currentProbe.color[i]??0)) > 65)
      ) {
        inputMs = display - probe.start;
        probe = null;
        const traceRequest=latencyTrace.complete(display,meta);
        if(traceRequest&&latencyTraceSupported)signal({latencyReport:traceRequest});
        feedback("Renk değişimi algılandı");
      }
    }
    function frame(now:number, meta:VideoFrameCallbackMetadata) {
      if (wsOnly || closed) return;
      clearTimeout(timeout);
      if (!rtcReady) {
        rtcReady = true;
        stopPreview();
        bytes = 0;
        drops = 0;
        decode = undefined;
        resetEvidence();
        if(frameWait.hidden)report({status:"RTC · Bağlı"});
      }
      dimensions(player.videoWidth, player.videoHeight);
      if (!suspended && !document.hidden) rtcPolicy.present(now);
      presented(meta.expectedDisplayTime ?? now,meta);
      callback = player.requestVideoFrameCallback(frame);
    }
    async function start(ice:RTCIceServer[]) {
      timeout = setTimeout(fallback, 12000);
      const iceStart=performance.now();
      const peer=pc = new RTCPeerConnection({ iceServers: ice, iceTransportPolicy: rtcPolicy.transport(ice, rtcOnly) });
      channel = pc.createDataChannel("input", { ordered: true });
      const inputChannel=channel;
      inputChannel.onopen=()=>pingInput();
      inputChannel.onmessage=({data})=>{
        if(channel!==inputChannel||closed||suspended||wsOnly)return;
        if(inputEcho.receive(data,performance.now()))tryInputUpgrade();
      };
      channel.onclose = () => {
        routeFence.cancel();inputEcho.reset();latencyTrace.clear();
        if (route === channel && !wsOnly && !closed) {
          if (control.readyState === 1) fallback();
          else fail("Giriş kanalı kapandı", true);
        }
      };
      const tr = pc.addTransceiver("video", { direction: "recvonly" });
      // Gerçek tarayıcı yetenekleri dışında codec ilan edilmez. Sunucu
      // gelen SDP'deki Main/SRST profilini ve seviye tavanını ayrıca denetler.
      const supported = RTCRtpReceiver.getCapabilities?.("video")?.codecs ?? [];
      const avc = supported.filter(c => c.mimeType.toLowerCase() === "video/h264"
        && c.sdpFmtpLine?.includes("packetization-mode=1"));
      const hevc = wantsHevc(codecPreference, rtcPolicy.hevcBlocked) ? supported.filter(c => c.mimeType.toLowerCase() === "video/h265") : [];
      if (typeof tr.setCodecPreferences === "function") {
        try {
          if (hevc.length || avc.length) tr.setCodecPreferences([...hevc, ...avc]);
          rtcHevcAttempted = hevc.length > 0;
        } catch {
          if (avc.length) tr.setCodecPreferences(avc);
        }
      }
      rtcAvailable = true;
      pc.ontrack = (e) => {
        if (wsOnly || closed) return;
        try {
          if ("jitterBufferTarget" in e.receiver)
            e.receiver.jitterBufferTarget = 0;
          else if (Reflect.has(e.receiver, "playoutDelayHint"))
            Reflect.set(e.receiver, "playoutDelayHint", 0);
        } catch {}
        player.srcObject = new MediaStream([e.track]);
        armPictureInPicture();
        player.play().catch(() => feedback("Oynatmak için dokun"));
        callback = player.requestVideoFrameCallback(frame);
      };
      peer.oniceconnectionstatechange = () => {
        if(peer.iceConnectionState==="connected" || peer.iceConnectionState==="completed")
          iceConnectedMs??=performance.now()-iceStart;
      };
      pc.onconnectionstatechange = () => {
        if (peer.connectionState === "failed") fallback();
      };
      // Send the original SDP first, then every candidate, including late
      // relay candidates. Gathering runs concurrently on the Mac and phone.
      const offer = await peer.createOffer();
      if (closed || wsOnly || rtcFallbackPending || pc !== peer) return;
      const pending: RTCIceCandidate[] = [];
      let offered = false;
      peer.onicecandidate = ({candidate}) => {
        if (!candidate?.candidate || closed || wsOnly || rtcFallbackPending) return;
        if (candidate.type==="relay" || candidate.candidate.includes(" typ relay "))
          firstRelayMs??=performance.now()-iceStart;
        if (offered) signal({candidate});
        else pending.push(candidate);
      };
      await peer.setLocalDescription(offer);
      if (closed || wsOnly || rtcFallbackPending || pc !== peer) return;
      offered = signal({
        offer, trickle:true,
        preferHevc: rtcHevcAttempted,
        preferDetail: codecPreference !== "hevc-low",
        hevcCapability: supported.some(c => c.mimeType.toLowerCase() === "video/h265"),
        hevcBlocked: rtcPolicy.hevcBlocked,
      });
      if (offered) for (const candidate of pending) signal({candidate});
    }
    async function tryHEVC() {
      if (!wantsHevc(codecPreference, hevcFailed || rtcPolicy.hevcBlocked) || !globalThis.VideoDecoder?.isConfigSupported) return;
      try {
        const support = await VideoDecoder.isConfigSupported({
          codec: hevcCodec,
          codedWidth: 2048,
          codedHeight: 1280,
          optimizeForLatency: true,
          hardwareAcceleration: "prefer-hardware",
        });
        if (!closed && wsOnly && support.supported) signal({ hevc: true });
      } catch {
        /* H.264 stays active. */
      }
    }
    function fallback() {
      if (wsOnly || closed || rtcFallbackPending) return;
      clearTimeout(timeout);
      // Codec değişimi ve geçici RTC hatası ayrı, sınırlı yeniden denemelerdir.
      // WebKit can stay in ICE "new" without gathering any candidates.
      // A working WS preview is already interactive. Reopening control here
      // would discard the mobile editor and interrupt an ordered key sequence.
      const keepPreview = !rtcOnly && !rtcReady && pc?.iceConnectionState==="new" &&
        video?.readyState===WebSocket.OPEN && frames>0 && frameWait.hidden &&
        performance.now()-lastPresentation<2000 && (!route || route===control);
      const recovery = keepPreview ? "websocket" : rtcPolicy.failure({
        available: rtcAvailable, attemptedHevc: rtcHevcAttempted, codec: rtcCodec, presented: rtcReady,
      });
      if (recovery !== "websocket") {
        rtcFallbackPending = true;
        return fail(recovery === "avc-retry"
          ? "H.265 bağlantısı kurulamadı, H.264 ile yeniden bağlanılıyor."
          : "WebRTC yeniden bağlanıyor.", true);
      }
      if (rtcOnly) {
        rtcPolicy.retryDirect();
        rtcFallbackPending = true;
        if (!globalThis.RTCPeerConnection) return fail("Bu tarayıcı WebRTC desteklemiyor.");
        return fail("WebRTC bağlantısı yeniden deneniyor.", true);
      }
      wsOnly = true;
      routeFence.cancel();inputEcho.reset();latencyTrace.clear();
      route = control;
      resetEvidence();
      signal({ fallback: true, iceState: pc?.iceConnectionState });
      tryHEVC();
      pc?.close();
      player.srcObject = null;
      if (video) return;
      awaitFrame(8000);
      frames = 0;
      bytes = 0;
      drops = 0;
      resetEvidence();
      if (!globalThis.VideoDecoder) {
        // Bekleyen macOS izni, TURN/codec hatası olarak gösterilmemeli.
        if (permissionPending) return;
        return fail(
          "WebRTC bağlantısı kurulamadı. TURN ayarlarını kontrol et.",
        );
      }
      startPreview();
    }
    function stopPreview() {
      if (!video) return;
      video.onopen = video.onclose = video.onmessage = null;
      video.close();
      video = null;
      if (decoder && decoder.state !== "closed") decoder.close();
      decoder=null;
      submitted.clear();
      wsHardwarePreference=undefined;
      canvas.hidden = true;
      canvas.width = 0;
    }
    const quality = $("quality");
    let qualityTimer:Timer|undefined;
    const idleFps = $("idleFps");
    let quietSince:number|undefined, requestedIdle=0;
    function updateIdleRate(now:number) {
      if (!idleFpsSupported || !idleFps) return;
      const setting=streamPreference("idleFps",idleFps.value);
      // Only reduce duplicates after sustained quiet on a healthy RTC path.
      // The capture helper independently bypasses this limit on real changes.
      const quiet=setting==="auto" && rtcReady && !video && !wsOnly &&
        frameWait.hidden && stats?.idle===true && now-lastReply<2000 &&
        now-lastInputAttempt>1000 && now-lastPresentation<900 && !adaptive.bad &&
        !probe && !armed && !composing && !virtualDeleteHeld && !physicalKeys.size && !pointers.size;
      if (!quiet) quietSince=undefined;
      else quietSince??=now;
      const target=setting!=="auto" ? Number(setting)
        : quietSince!==undefined && now-quietSince>=8000 ? 2 : 4;
      if (target!==requestedIdle && signal({idleFps:target})) requestedIdle=target;
    }
    const sendIdleFps=()=>updateIdleRate(performance.now());
    if (idleFps) idleFps.onchange = sendIdleFps;
    const qualityChanged = () => {
      clearTimeout(qualityTimer);
      qualityTimer = setTimeout(() => {
        const level=quality.value==="auto" ? "auto" : Number(quality.value);
        applyQuality(adaptive.selectResolution(level,performance.now()));
      }, 300);
    };
    quality.onchange=qualityChanged;
    control.onopen = () => {
      signal({ping:performance.now()});
      if (quality.value !== "auto") qualityChanged();
    };
    function startPreview() {
      if (closed || video) return;
      video = new WebSocket(url + "/video");
      const socket = video;
      function rejectHEVC() {
        if (closed || video !== socket || hevcFailed) return;
        hevcFailed = true;
        clearTimeout(hevcTimer);
        signal({ hevc: false });
        signal({ idr: true });
        needKey = true;
        decoderConfig = undefined;
        submitted.clear();
        replaceDecoder();
      }
      function previewFailed() {
        if (closed || video !== socket) return;
        stopPreview();
        if (wsOnly) fail("Video bağlantısı kesildi", true);
      }
      video.binaryType = "arraybuffer";

      let needKey = true,
        pts = 0,
        lastPTS:number|undefined,
        config:string|undefined,
        decoderConfig:string|undefined;
      const ctx = canvas.getContext("2d", { alpha: false });
      if(!ctx){previewFailed();return;}
      let generation=0;
      function decoderFailure() {
        if (closed || socket!==video) return;
        const codec=decoderConfig;
        // A hardware hint may be rejected asynchronously, including on
        // Safari. Retry the same codec with the browser default just once.
        if (decoderPolicy.retryWithoutHardware(codec)) {
          needKey=true;
          decoderConfig=undefined;
          wsHardwarePreference=false;
          clearTimeout(hevcTimer);
          submitted.clear();
          replaceDecoder();
          signal({idr:true});
          return;
        }
        if (codec===hevcCodec) rejectHEVC();
        else previewFailed();
      }
      function replaceDecoder() {
        const id=++generation;
        if(decoder&&decoder.state!=="closed")decoder.close();
        decoder=new VideoDecoder({
          output: (f)=>{
            try {
              if(closed||socket!==video||id!==generation)return;
              if(decoderConfig===hevcCodec)clearTimeout(hevcTimer);
              hevcActive=decoderConfig===hevcCodec;
              canvas.hidden=false;
              decode=performance.now()-(submitted.get(f.timestamp)??NaN);
              submitted.delete(f.timestamp);
              if(canvas.width!==f.displayWidth||canvas.height!==f.displayHeight){
                canvas.width=f.displayWidth;
                canvas.height=f.displayHeight;
                dimensions(canvas.width,canvas.height);
              }
              ctx?.drawImage(f,0,0);
              presented(performance.now());
            } catch {
              decoderFailure();
            } finally { f.close(); }
          },
          error:()=>{if(id===generation)decoderFailure();},
        });
      }
      replaceDecoder();
      video.onopen = () => signal({ idr: true });
      video.onclose = previewFailed;
      video.onmessage = (e) => {
        if (closed || video !== socket || !decoder) return;
        if (!(e.data instanceof ArrayBuffer) || e.data.byteLength<25) {
          drops++;
          signal({idr:true});
          return;
        }
        const header = new DataView(e.data);
        const data = new Uint8Array(e.data, 20),
          t = header.getUint32(12);
        bytes += data.length;
        const delta=lastPTS===undefined?1:(t-lastPTS)>>>0;
        if(delta>0x80000000) {
          // A stale capture callback is not a 71-minute time jump. Recover
          // from a fresh sync frame, keeping the decoder timeline monotonic.
          drops++;
          relativeDelay.reset();
          lastPTS=undefined;
          decoder.reset();
          submitted.clear();
          needKey=true;
          signal({idr:true});
          return;
        }
        pts+=Math.max(1,delta);
        lastPTS=t;
        lastArrival=performance.now();
        queueLag=relativeDelay.observe(lastArrival,pts/1000);
        const flags = header.getUint32(8);
        lastWsIdle=Boolean(flags&8);
        const key = Boolean(flags & 4),
          hevc = Boolean(flags & 2);
        if (hevc && hevcFailed) return;
        if (key) {
          // Swift prefixes each sync access unit with VPS/SPS/PPS or SPS/PPS.
          config = hevc
            ? hevcCodec
            : "avc1." +
              Array.from(data.subarray(5, 8), (x) =>
                x.toString(16).padStart(2, "0"),
              ).join("");
        }
        // A 60 fps stream can briefly queue a few frames on the phone.
        // Resetting at two queued frames forces a keyframe wait and the
        // visible rate collapses until the next IDR.
        const oldest=submitted.size?performance.now()-(submitted.values().next().value??NaN):0;
        // A 4 Hz WebKit decoder may legitimately wait for several startup
        // samples. Do not constantly reset it before the first presentation.
        const lateMotion=frames>0 && !lastWsIdle && submitted.size>=4 && oldest>400;
        if (decoder.decodeQueueSize > 14 || submitted.size > 24 || lateMotion) {
          drops += submitted.size;
          decoder.reset();
          submitted.clear();
          needKey = true;
          signal({ idr: true });
        }
        if (needKey && !key) {
          drops++;
          return;
        }
        if (needKey || (key && config !== decoderConfig)) {
          if (decoderConfig && decoderConfig !== config) {
            decoder.reset();
            submitted.clear();
          }
          if (decoderConfig !== config) {
            clearTimeout(hevcTimer);
            if (hevc) hevcTimer = setTimeout(rejectHEVC, 2200);
          }
          decoderConfig = config;
          try {
            if (!config) throw new Error("Eksik codec profili");
            wsHardwarePreference=decoderPolicy.configure(decoder,config);
          } catch {
            return decoderFailure();
          }
          needKey = false;
        }
        submitted.set(pts, performance.now());
        try {
          decoder.decode(
            new EncodedVideoChunk({
              type: key ? "key" : "delta",
              timestamp: pts,
              data,
            }),
          );
        } catch {
          return decoderFailure();
        }
      };
    }
    control.onmessage = async (e) => {
      const m=decodeControlMessage(e.data);
      if (closed||!m) return;
      if (m.error)
        return fail(m.error, String(m.error).includes("Yakalama durdu"));
      if(m.latencyTrace){latencyTrace.acceptNative(m.latencyTrace,performance.now());return;}
      if(m.latencyReport){latencyTrace.acceptServer(m.latencyReport,performance.now());return;}
      if(m.inputBarrierAck!==undefined){
        // ACK, yalnız o bariyerden sonra WS'ye yeni giriş gitmediyse geçişi açar.
        if(routeFence.acknowledge(m.inputBarrierAck,performance.now())&&route===control&&channel?.readyState==="open"&&!wsOnly&&!rtcFallbackPending&&quietInput()&&inputEcho.value(performance.now())!==undefined&&preferChannel())route=channel;
        return;
      }
      if (m.permissionPending === true && !frames) {
        permissionPending = true;
        report({status:"Mac izinleri kontrol ediliyor…"});
        awaitFrame(35000);
        return;
      }
      if (m.boardPasteSupported === true) boardPasteSupported = true;
      if (m.boardAck !== undefined) {
        if (pendingBoard?.id === m.boardAck) pendingBoard.finish(m.verified === true, m.revision);
        else if (m.verified && pasteRecovery?.boardID === m.boardAck) acceptVisiblePaste();
        return;
      }
      if (m.pasteAck !== undefined) {
        if (m.receipt === "verified" && pasteRecovery?.lateID === m.pasteAck) {
          acceptVisiblePaste();
          return;
        }
        if (pendingEdit?.source !== "paste" || pendingEdit.id !== m.pasteAck) return;
        if (m.receipt === "mismatch") traceKeyboard("paste_mismatch");
        if (m.receipt === "unavailable") {
          // Keep terminals and other controls without AX text support usable.
          traceKeyboard("paste_unavailable");
          feedback("Bu alanda metni Mac’ten kontrol et.");
        }
        finishEdit(m.pasteAck, m.receipt === "verified" || m.receipt === "unavailable");
        return;
      }
      if (m.editAck !== undefined) {
        if (pendingEdit?.source === "edit") finishEdit(m.editAck, m.accepted === true, m.canFinishDelete);
        return;
      }
      if (m.textChanged === true) {
        // A legacy response has no field identity. Never clear another draft.
        feedback("Mac’teki metin veya imleç değişti. Düzenlemek istediğin alanı yeniden seç.");
        return;
      }
      if (m.inputRejected === true) {
        feedback("Giriş olayı geçersiz; bağlantı açık.");
        return;
      }
      if (typeof m.dictation === "boolean") {
        if (!suspended && !document.hidden)
          window.dispatchEvent(
            new CustomEvent("dictation", {
              detail: {
                active: m.dictation,
                recent:
                  m.known === true &&
                  !m.initial &&
                  performance.now() - trustedTap < 1600,
              },
            }),
          );
        return;
      }
      if (Number.isSafeInteger(m.clipboard)) {
        if (!document.hidden && !suspended)
          window.dispatchEvent(
            new CustomEvent("clipboard-change", { detail: m }),
          );
        return;
      }
      if (Number.isSafeInteger(m.fieldProbe)) {
        if (!document.hidden&&!suspended) receiveFieldProbe(m);
        return;
      }
      if (Array.isArray(m.fields)) {
        fields = m.fields.filter(validFieldRect);
        fieldsAt = performance.now();
        return;
      }
      if (
        m.fieldTap === tapID &&
        performance.now() - tappedAt < 900 &&
        !document.hidden &&
        !suspended
      ) {
        receiveFieldTap(m);
        return;
      }
      if (m.idleFps!==undefined && [2,4,6,8,10].includes(m.idleFps)) idleFpsApplied = m.idleFps;
      if (m.ice) {
        policyAt ??= performance.now();
        displayPixels=m.displayPixels?.replace("x","×");
        rtcOnly = m.rtcOnly === true;
        // Wait for the authenticated transport policy before opening /video.
        if (!rtcOnly && globalThis.VideoDecoder) startPreview();
        awaitFrame(15000);
        editAckSupported=m.editAckSupported===true;
        pasteAckSupported=m.pasteAckSupported===true;
        if (m.panelAssets) {
          const [script, style] = m.panelAssets;
          const current = document.querySelector('script[src="/app.js?'+script+'"]') &&
            document.querySelector('link[href="/style.css?'+style+'"]');
          $("updateNotice").hidden = !!current;
        }
        inputFenceSupported=m.inputFenceSupported===true;
        latencyTraceSupported=m.latencyTraceSupported===true;
        focusSupported=m.focusSupported===true;
        idleFpsSupported = m.idleFpsSupported === true;
        fieldProbeSupported = m.fieldProbeSupported === true;
        sendIdleFps();
        try {
          await start(m.ice);
        } catch {
          fallback();
        }
      }
      if (m.answer && pc && !wsOnly && !rtcFallbackPending) {
        answerAt ??= performance.now();
        try {
          answerReady = pc.setRemoteDescription(m.answer);
          await answerReady;
          if (!closed && !wsOnly) {
            rtcCodec = m.rtcCodec === "h265" ? "h265" : "h264";
            detailFallback=m.detailFallback===true && rtcCodec==="h264";
            rtcHevcLevel = rtcCodec === "h265" ? m.rtcHevcLevel : undefined;
          }
        } catch {
          fallback();
        }
      }
      if (m.candidate && pc && answerReady) {
        const peer = pc;
        try {
          await answerReady;
          if (!closed && !wsOnly && !rtcFallbackPending && pc === peer)
            await peer.addIceCandidate({candidate:m.candidate, sdpMLineIndex:0});
        } catch {
          // Other network interfaces may still succeed, keep the ICE deadline.
        }
      }
      if (m.fallback) fallback();
      // A queued pre-suspension pong cannot acknowledge this wake.
      if (m.pong != null && m.pong >= wakePing && !suspended && !closed) {
        clearTimeout(watchdog);
        lastReply = performance.now();
        rtt = lastReply - m.pong;
        stats = m.stats;
      }
    };
    screenBox.addEventListener("pointerdown", resume);
    function resume() {
      if (!wsOnly && player.paused && player.srcObject)
        player.play().catch(() => {});
    }
    const fmt = (v:number|undefined) => (finite(v) ? v.toFixed(1) : "—");
    // A suspended WebKit peer can leave a stats request unresolved. Allow
    // a fresh sample after the deadline and discard late results.
    let samplingSince:number|undefined, pendingStats=0;
    let lastStatsAt=-Infinity, quietReports=0, lastInboundAt:number|undefined;
    // Keep the control heartbeat independent from costly ICE/decoder reports.
    // With a fixed resolution there is no upward resize left to probe.
    // Still sample each second while the bitrate is recovering or at risk.
    function coast(now:number) {
      return navigator.maxTouchPoints>0 && $("metrics").hidden && !video &&
        stats?.idle===true && now-lastReply<2000 && now-lastInputAttempt>2000 &&
        now-lastPresentation<600 && quietReports>=3 && adaptive.budget===100 &&
        !adaptive.bad && (quality.value!=="auto" || (adaptive.level===5 && adaptive.good>=3)) &&
        now-lastStatsAt<2700 && !probe && !armed;
    }
    async function sample(started:number) {
      let total:number|undefined, count:number|undefined, lost:number|undefined, received:number|undefined, emitted:number|undefined, jitterTotal:number|undefined;
      let receivedReport=false;
      if (pc && !video && !wsOnly && pendingStats<2) {
        const peer=pc,generation=evidenceGeneration;
        // Permit one replacement if WebKit abandons the first promise.
        // Bound retained report continuations even if both never settle.
        pendingStats++;
        let report:RTCStatsReport|undefined;
        try { report=await peer.getStats(); }
        catch { /* The presentation clock and authenticated echoes remain usable. */ }
        finally { pendingStats--; }
        if (closed || suspended || video || wsOnly || pc!==peer || samplingSince!==started ||
            repairing || generation!==evidenceGeneration) return;
        if (performance.now()-started>1500) report=undefined;
        let inbound:(RTCInboundRtpStreamStats & {powerEfficientDecoder?:boolean})|undefined, selected:RTCIceCandidatePairStats|undefined;
        report?.forEach((s) => {
          if (s.type==="inbound-rtp" && (s.kind==="video" || s.mediaType==="video") &&
              (!inbound || (s.bytesReceived??0)>(inbound.bytesReceived??0))) inbound=s;

        });
        if (report) selected=selectedIcePair(report,inbound?.transportId);
        if (inbound) {
          if (trackId!==undefined && trackId!==inbound.id) resetEvidence();
          // WebKit may return a cached report while the control pong advances.
          // Never treat frozen loss counters as fresh recovery evidence.
          receivedReport=!finite(inbound.timestamp) || lastInboundAt===undefined || inbound.timestamp>lastInboundAt;
        }
        if (inbound && report && receivedReport) {
          if (finite(inbound.timestamp)) lastInboundAt=inbound.timestamp;
          lastStatsAt=started;
          trackId=inbound.id;
          const mime = inbound.codecId===undefined?undefined:report.get(inbound.codecId)?.mimeType?.toLowerCase();
          if (mime === "video/h265") inboundRtcCodec = "h265";
          else if (mime === "video/h264") inboundRtcCodec = "h264";
          bytes=inbound.bytesReceived??0;
          drops=inbound.framesDropped??0;
          total=inbound.totalDecodeTime;
          count=inbound.framesDecoded;
          lost=inbound.packetsLost;
          received=inbound.packetsReceived;
          emitted=inbound.jitterBufferEmittedCount;
          jitterTotal=inbound.jitterBufferDelay;
          const decoded=positiveDelta(count,previous.count);
          decode=decoded!==undefined&&decoded>0?(positiveDelta(total,previous.total)??NaN)*1000/decoded:undefined;
          const emittedDelta=positiveDelta(emitted,previous.emitted);
          jitterMs=emittedDelta!==undefined&&emittedDelta>0?(positiveDelta(jitterTotal,previous.jitterTotal)??NaN)*1000/emittedDelta:undefined;
          decoderInfo=typeof inbound.powerEfficientDecoder==="boolean"
            ? (inbound.powerEfficientDecoder?"Verimli çözücü bildiriliyor":"Verimli çözücü bildirilmiyor")
            : (typeof inbound.decoderImplementation==="string"?inbound.decoderImplementation.slice(0,80):undefined);
        }
        if (selected && report && receivedReport) {
          if (pairId!==undefined && pairId!==selected.id) {
            adaptive.resetEvidence();
            idlePresentation.reset();
            quietReports=0;
          }
          pairId=selected.id;
          mediaRTT=finite(selected.currentRoundTripTime) && selected.currentRoundTripTime>=0?selected.currentRoundTripTime*1000:undefined;
          mediaIcePath=icePath(report.get(selected.localCandidateId),report.get(selected.remoteCandidateId));
        } else {mediaRTT=undefined;mediaIcePath=undefined;}
        try{const pair=peer.sctp?.transport?.iceTransport?.getSelectedCandidatePair?.();dcIcePath=icePath(pair?.local,pair?.remote);}catch{dcIcePath=undefined;}
      }
      if (!video && !receivedReport) {
        decode=jitterMs=decoderInfo=mediaRTT=mediaIcePath=undefined;
      }
      const time=performance.now(),seconds=(time-previous.time)/1000;
      if(seconds<=0)return;
      const fps=(positiveDelta(frames,previous.frames)??NaN)/seconds;
      const validCounters=!!video || receivedReport;
      // Do not turn frozen counters into a zero bitrate followed by a spike.
      const mbps=validCounters ? (positiveDelta(bytes,previous.bytes)??NaN)*8/seconds/1e6 : undefined;
      const wsMs=time-lastReply<=3500 ? rtt : undefined;
      const dcMs=video ? undefined : inputEcho.value(time);
      const iceMs=!video && receivedReport ? mediaRTT : undefined;
      const latency=roundTrip(iceMs,dcMs,wsMs);
      const mediaLatency=video || latency?.source!=="WS" ? latency : undefined;
      const sourceElapsed=positiveDelta(stats?.time,previous.sourceTime)??NaN;
      const captureFPS=sourceElapsed>0?(positiveDelta(stats?.seq,previous.seq)??NaN)*1000/sourceElapsed:undefined;
      const dropDelta=positiveDelta(drops,previous.drops);
      const lostDelta=positiveDelta(lost,previous.lost);
      const receivedDelta=positiveDelta(received,previous.received);
      const lossSum=(lostDelta??NaN)+(receivedDelta??NaN);
      const lossRatio=lossSum>0?(lostDelta??NaN)/lossSum:undefined;
      const queueMs=video && time-(lastArrival??NaN)<2000
        ? Math.max(queueLag??0,lastWsIdle===false&&submitted.size>=4?time-(submitted.values().next().value??NaN):0)
        :undefined;
      const fresh=seconds>=.25 && seconds<=4 && sourceElapsed>0 && sourceElapsed<=4500 &&
        finite(captureFPS) && captureFPS>0 && (video!=null || receivedReport);
      const cleanIdle=fresh && stats?.idle===true && (dropDelta??0)===0 && (lostDelta??0)===0;
      const deliveryFPS=idlePresentation.observe(cleanIdle,fps,captureFPS,seconds);
      quietReports=cleanIdle && finite(captureFPS) && deliveryFPS>=captureFPS*.8
        ? Math.min(3,quietReports+1) : 0;
      if (!fresh) adaptive.breakStreak();
      if (stats && frames && !document.hidden && fresh) {
        applyQuality(adaptive.observe({fresh,zoomed:zoomScale>1,rtt:mediaLatency?.ms,rttSource:mediaLatency?.source,fps:deliveryFPS,
          sourceFps:captureFPS,idle:stats.idle,queueMs,jitterMs,lost:lostDelta,
          lossRatio,drops:dropDelta},time));
      }
      previous={time,frames,bytes:validCounters?bytes:undefined,drops,total,count,lost,received,emitted,jitterTotal,
        seq:stats?.seq,sourceTime:stats?.time};
      if (!closed)
        report({
          status: frames
            ? (video ? "WS" : "RTC") + " · " + Math.round(fps) + " fps"
            : permissionPending ? "Mac izinleri kontrol ediliyor…" : "Bağlanıyor…",
          history: [...history],
          summary:{fps:fmt(fps),mbps:fmt(mbps),rtt:fmt(latency?.ms),source:latency?.source,idle:stats?.idle},
          codecNote: !video && detailFallback && (inboundRtcCodec ?? rtcCodec)==="h264"
            ? "H.265 bu bağlantıda 1200×750 ile sınırlı. Netliği korumak için H.264 kullanılıyor."
            : undefined,
          idleFpsSupported,
          codec: video
            ? "WebSocket" + (hevcActive ? " · HEVC / H.265" : " · H.264")
            : "WebRTC" + ((inboundRtcCodec ?? rtcCodec) === "h265"
              ? " · HEVC / H.265" : (inboundRtcCodec ?? rtcCodec) === "h264"
                ? " · H.264" : " · Codec bekleniyor"),
          resolution:
            (screenBox.naturalWidth || 0) +
            "×" +
            (screenBox.naturalHeight || 0),
          rows: [
            ...(displayPixels ? [["Mac ekranı",displayPixels]] : []),
            ...(firstFrameAt!==undefined ? [["İlk canlı kare",fmt(firstFrameAt-openedAt)+" ms"]] : []),
            ...(!video && policyAt!==undefined && answerAt!==undefined && firstFrameAt!==undefined && firstFrameAt>=answerAt
              ? [["Hazırlık / SDP / görüntü",[policyAt-openedAt,answerAt-policyAt,firstFrameAt-answerAt].map(fmt).join(" / ")+" ms"]] : []),
            ...(returnMs!==undefined ? [["Sekmeye dönüş",fmt(returnMs)+" ms"]] : []),
            ...(!video && detailFallback && (inboundRtcCodec ?? rtcCodec)==="h264"
              ? [["H.264 nedeni","H.265 sınırı 1200×750"]] : []),
            ["Codec tercihi", codecPreference === "auto" ? "Otomatik" : codecPreference !== "h264" && (video ? !hevcActive : (inboundRtcCodec ?? rtcCodec) === "h264") ? "H.265 · H.264 yedeği" : codecPreference !== "h264" ? "H.265" : "H.264"],
            ...(rtcCodec === "h265" && !video && (rtcHevcLevel??NaN) < 150 ? [["HEVC profil sınırı", "1200×750 · 30 FPS"]] : []),
            ["Bit hızı hedefi", "%" + adaptive.budget],
            ...(stats?.focused ? [["Netlik önceliği","Görünen alan"]] : []),
            ["Mac kodlayıcı",stats? (stats.hw?"Donanım":"Yazılım"):"—"],
            ["Telefon çözücü", video ? (wsHardwarePreference===true?"Donanım öncelikli (doğrulanmadı)":wsHardwarePreference===false?"Otomatik (doğrulanmadı)":"WebCodecs · bilinmiyor") : decoderInfo??"RTC · bilinmiyor"],
            ["Ek video kuyruğu / jitter",fmt(queueMs)+" / "+fmt(jitterMs)+" ms"],
            ["Akış", stats?.idle == null ? "—" : stats.idle ? "Durgun · " + idleFpsApplied + " FPS hedefi" : "Hareket · " + (rtcCodec === "h265" && !video && (rtcHevcLevel??NaN) < 150 ? 30 : 60) + " FPS hedefi"],
            [
              "Giriş",
              route === control || wsOnly
                ? "WebSocket"
                : channel?.readyState === "open"
                  ? "DataChannel"
                  : "WebSocket",
            ],
            ["Veri hızı", fmt(mbps) + " Mb/s"],
            ["Kodlanan / sunum", fmt(captureFPS) + " / " + fmt(fps) + " fps"],
            [
              "RTT WS / DC / ICE",
              fmt(wsMs) + " / " + fmt(dcMs) + " / " + fmt(iceMs) + " ms",
            ],
            ...(!video && iceConnectedMs!==undefined ?
              [["İlk TURN adayı / ICE bağlantısı",fmt(firstRelayMs)+" / "+fmt(iceConnectedMs)+" ms"]] : []),
            ...(mediaIcePath ? [["Görüntü ICE yolu",mediaIcePath]] : []),
            ...(dcIcePath ? [["DataChannel ICE yolu",dcIcePath]] : []),
            ["Düşen kaynak / alıcı", (stats?.drops ?? "—") + " / " + drops],
            ["Yakalama yaşı", stats?.capture===0 && stats.idle ? "Tekrar karesi" : fmt((stats?.capture ?? NaN) / 1000) + " ms"],
            [
              "Kodlama / çözme",
              fmt((stats?.encode??NaN) / 1000) + " / " + fmt(decode) + " ms",
            ],
            ["Tık → renk", fmt(inputMs) + " ms"],
            ...latencyTrace.rows(),
          ],
        });
    }
    const timer=setInterval(()=>{
      if (closed || suspended || (document.hidden && !pictureInPictureOpen())) return;
      if(performance.now()-lastReply>10000)return fail("Bağlantı zaman aşımına uğradı",true);
      if(control.readyState!==1)return;
      // Slow getStats must not accumulate promises or stop control keepalives.
      signal({ping:performance.now()});
      if (document.hidden) return;
      const now=performance.now(), elapsed=now-historyTime;
      if (elapsed>0 && elapsed<2000 && frames>=historyFrames) {
        history.push((frames-historyFrames)*1000/elapsed);
        if (history.length>60) history.shift();
      }
      historyFrames=frames;
      historyTime=now;
      // Preserve control keepalives. On a healthy, quiet mobile receiver,
      // sample data-channel RTT with ICE stats unless a route upgrade waits.
      const resting=coast(now);
      if (!resting || route===control) pingInput();
      // Check before sampling: Safari can lose its video callback or leave
      // getStats pending while both the input and signaling paths still work.
      if (frames && (frameWait.hidden || repairing)) {
        const action=frameRecovery(performance.now()-lastPresentation,repairing);
        if (action==="refresh") {
          cancelAll();
          if (closed) return;
          repairing=true;
          quietSince=undefined;
          saveStill();
          pauseTyping();
          frameWait.hidden=false;
          rearmVideo();
          resume();
          if (signal({idr:true})) report({status:"Görüntü yenileniyor…"});
          return;
        }
        if (action==="reconnect") return fail("Video akışı durdu",true);
        if (repairing) return;
      }
      const started=performance.now();
      updateIdleRate(started);
      if (samplingSince !== undefined) {
        if (started-samplingSince < 3000) return;
        adaptive.breakStreak();
        idlePresentation.reset();
        quietReports=0;
      }
      if (resting) return;
      samplingSince=started;
      sample(started).catch(()=>{
        if (!closed && samplingSince===started) {
          adaptive.breakStreak();
          idlePresentation.reset();
          quietReports=0;
          feedback("Ölçüm alınamadı");
        }
      }).finally(()=>{
        if (samplingSince===started) samplingSince=undefined;
      });
    },1000);
    let wakePing = -Infinity, watchdog:Timer|undefined,
      suspended = false;
    function suspend() {
      if (frames) rememberView();
      if (closed || !frames || control.readyState !== 1) return false;
      // Picture in Picture keeps showing the Mac after Safari goes back.
      // Pausing or suspending here would freeze that window.
      if (pictureInPictureOpen()) return true;
      saveStill();
      suspended = true;
      repairing = false;
      routeFence.cancel();inputEcho.reset();latencyTrace.clear();
      rtcPolicy.start();
      resetEvidence();
      trustedTap = -Infinity;
      clearTimeout(refreshTimer);
      clearTimeout(watchdog);
      clearTimeout(hevcTimer);
      clearTimeout(frameDeadline);
      frameWait.hidden = false;
      fields = [];
      tapID++;
      pauseTyping();
      // Leave the receiver attached. The Mac suspends capture and forces an IDR on wake.
      signal({ suspend: true });
      return true;
    }
    function rearmVideo() {
      if (!video && player.srcObject && callback !== undefined) {
        player.cancelVideoFrameCallback(callback);
        callback = player.requestVideoFrameCallback(frame);
      }
    }
    function wake() {
      if (
        closed ||
        control.readyState !== 1 ||
        (video && video.readyState !== 1) ||
        (!video && pc?.connectionState !== "connected" &&
          !(pc?.connectionState === "disconnected" && rtcReady && player.srcObject))
      )
        return false;
      const wasSuspended=suspended;
      const continuous=!wasSuspended && !video && rtcReady && player.readyState>=2 &&
        !player.paused && player.srcObject && player.error===null;
      suspended = false;
      repairing = false;
      samplingSince=undefined;
      resetEvidence();
      if (!document.hidden) {
        returningAt=performance.now();
        // A continuing PiP stream or very brief switch has no encoder to
        // restart. Wait for one presented frame before accepting input.
        if (continuous) {
          // Keep the cached frame over a temporarily retired Safari surface.
          // After a long PiP session the preview has expired, so leave the
          // playing video visible behind the small progress indicator.
          frameWait.classList.toggle("refreshing",true);
          awaitFrame(4000,650);
        } else awaitFrame(4000);
      }
      lastReply = performance.now();
      rearmVideo();
      quietSince=undefined;
      if (wasSuspended) signal({ suspend: false });
      else if (!continuous) signal({ idr:true });
      sendIdleFps();
      rtt = undefined;
      wakePing = lastReply;
      // A thrown send already triggered fail() and a new generation. If the
      // socket merely stopped being open, let the owner replace it instead.
      if (!signal({ ping: wakePing })) return closed;
      resume();
      clearTimeout(watchdog);
      // On iOS the two paths can thaw seconds apart. If both stay silent,
      // recover quickly. A live video buys the control path one more probe,
      // and a fresh pong leaves the bounded first-frame deadline in charge.
      if (!document.hidden) watchdog = setTimeout(() => {
        if (closed || suspended || document.hidden) return;
        if (!frameWait.hidden) return fail("Bağlantı zaman aşımına uğradı", true);
        if (!signal({ping:performance.now()})) return;
        watchdog = setTimeout(() => {
          if (!closed && !suspended && !document.hidden) fail("Bağlantı zaman aşımına uğradı", true);
        },2500);
      },1800);
      return true;
    }
    function traceKeyboard(event:string) {
      if (control.readyState===1 && !closed && !suspended && control.bufferedAmount<4096) {
        try {control.send(JSON.stringify({keyboardDiag:event}));} catch { /* Teşhis ağ kesintisinde girdi akışına dokunmaz. */ }
      }
    }
    function traceScroll(event:string) {
      if(control.readyState===1&&!closed&&!suspended&&control.bufferedAmount<4096){
        try{control.send(JSON.stringify({scrollDiag:event}));}catch{/* Ağ kesintisinde teşhis gönderilmez. */}
      }
    }
    function checkReceipt(type:"paste"|"board"|"edit",id:number) {
      if (!closed && !suspended && !document.hidden && control.bufferedAmount < 4096)
        signal({[type === "board" ? "checkBoard" : type === "paste" ? "checkPaste" : "checkEdit"]:id});
    }
    return { close, input, suspend, wake, traceKeyboard, traceScroll, checkReceipt };
  }
  function imageGeometry() {
    const img = $("screen"),
      r = img.getBoundingClientRect(),
      ratio = img.naturalWidth / img.naturalHeight;
    if (!ratio || !r.width || !r.height) return null;
    let w = r.width,
      h = r.height;
    if (w / h > ratio) w = h * ratio;
    else h = w / ratio;
    return {
      left: r.left + (r.width - w) / 2,
      top: r.top + (r.height - h) / 2,
      width: w,
      height: h,
    };
  }
  const clamp = (n:number, min:number, max:number) => Math.max(min, Math.min(max, n));
  function norm(e:Cursor, clamped = false, r:Geometry|null = imageGeometry()):Point|null {
    if (!r) return null;
    let x = (e.clientX - r.left) / r.width,
      y = (e.clientY - r.top) / r.height;
    if (clamped) return { x: clamp(x, 0, 1), y: clamp(y, 0, 1) };
    return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null;
  }
  // Hassas tık ayrı ve isteğe bağlıdır. Ekranı büyütmez, piksel tahmin etmez.
  let precisionMode=false, aimAnimation:number|undefined, aimContact:Cursor|null=null;
  const AIM_GAIN=0.36, AIM_SCALE=3;
  let lensCorner:Point|null=null, lastLensPaint=-Infinity;
  // A deliberate hold or fine adjustment locks the target until release.
  // A quick vertical swipe can scroll without switching modes or clicking.
  function precisionSwipe(g:Gesture, e:Cursor) {
    if (g.aimLocked) return false;
    const dx=Math.abs(e.clientX-g.x), dy=Math.abs(e.clientY-g.y);
    const elapsed=Math.max(1,performance.now()-g.downAt);
    if (elapsed >= 180 || (dx >= 9 && dx > dy) || (dy >= 9 && dy/elapsed < .24))
      g.aimLocked=true;
    if (g.aimLocked || dy < 16 || dy < 1.4*dx || dy/elapsed < .32) return false;
    g.precision=false;
    hideAim();
    return true;
  }
  function geometryStable(saved:Geometry,current:Geometry|null) {
    return !!current && Math.max(Math.abs(current.left-saved.left),Math.abs(current.top-saved.top),
      Math.abs(current.width-saved.width),Math.abs(current.height-saved.height))<=0.75;
  }
  function releasePoint(g:Gesture,e:Cursor):Point {
    const delta=Math.hypot(e.clientX-g.x,e.clientY-g.y);
    // Sabit video: parmak kalkarken yapılan küçük düzeltmeyi aynen kullan.
    // Klavye, URL çubuğu veya hareketli görüntü yerleşimi değişirse ilk teması koru.
    return g.mode==="tap" && delta<=6 && geometryStable(g.geometry,imageGeometry())
      ? norm(e,false,g.geometry)??g.point : g.point;
  }
  // Work in CSS pixels along each axis. Keep the original fine control
  // near the touch, then smoothly make up the remaining distance. Ease
  // back to fine control near the target, before Safari's screen edges.
  function aimTravel(delta:number, room:number) {
    if (room<=0 || delta===0) return 0;
    const travel=Math.abs(delta);
    const reach=room-Math.min(18,room*.16);
    if (travel>=reach) return Math.sign(delta)*room;
    const fine=Math.min(50,reach*.30);
    const t=clamp((travel-fine)/(reach-fine),0,1);
    const smooth=t*t*(3-2*t);
    return Math.sign(delta)*(travel*AIM_GAIN + (room-reach*AIM_GAIN)*smooth);
  }
  function aimPoint(g:Gesture,e:Cursor):Point {
    const r=g.geometry, bounds=g.aimBounds??r;
    const dx=e.clientX-g.x, dy=e.clientY-g.y;
    const roomX=dx<0 ? g.x-bounds.left : bounds.left+bounds.width-g.x;
    const roomY=dy<0 ? g.y-bounds.top : bounds.top+bounds.height-g.y;
    return {
      x:clamp(g.point.x+aimTravel(dx,roomX)/r.width,0,1),
      y:clamp(g.point.y+aimTravel(dy,roomY)/r.height,0,1),
    };
  }
  function hideAim() {
    if(aimAnimation!==undefined)globalThis.cancelAnimationFrame?.(aimAnimation);
    aimAnimation=undefined;aimContact=null;lensCorner=null;lastLensPaint=-Infinity;
    $("aimLens").hidden=true;$("aimMark").hidden=true;
    const lens=$("aimSample") as HTMLCanvasElement;
    // Release the Retina backing store when the lens disappears.
    if (lens.width) lens.width=lens.height=0;
  }
  function showAim(g:Gesture,e:Cursor) {
    aimContact={clientX:e.clientX,clientY:e.clientY};
    g.current=aimPoint(g,e);
    if ($("aimLens").hidden) paintAim(g);
    else scheduleAim(g);
  }
  function scheduleAim(g:Gesture) {
    if (aimAnimation !== undefined) return;
    if (typeof globalThis.requestAnimationFrame !== "function") return paintAim(g);
    aimAnimation=requestAnimationFrame(()=>{
      aimAnimation=undefined;
      if (gesture!==g || !aimContact || document.hidden) return hideAim();
      if (!geometryStable(g.geometry,imageGeometry())) return cancelAll();
      paintAim(g);
    });
  }
  function paintAim(g:Gesture) {
    const e=aimContact,p=g.current;
    if (!e || !p || gesture!==g || document.hidden) {hideAim();return;}
    const rect=g.geometry, stage=$("stage").getBoundingClientRect();
    const lens=$("aimLens"), mark=$("aimMark");
    const x=rect.left+p.x*rect.width-stage.left,y=rect.top+p.y*rect.height-stage.top;
    mark.style.left=x+"px";mark.style.top=y+"px";
    mark.hidden=false;
    const size=Math.max(48,Math.min(126,stage.width-12,stage.height-16));
    // Anchor the lens in a free corner. Keep it still until a finger or
    // the crosshair comes close, including on short landscape viewports.
    const inset=size/2+6;
    const clearance=(c:Point)=>Math.min(Math.hypot(c.x-x,c.y-y),
      Math.hypot(c.x-e.clientX+stage.left,c.y-e.clientY+stage.top));
    if (!lensCorner || clearance(lensCorner)<inset+24) {
      const corners=[inset,stage.width-inset].flatMap(cx=>
        [inset,stage.height-inset].map(cy=>({x:cx,y:cy})));
      const best=corners.reduce((a,b)=>clearance(b)>clearance(a)?b:a);
      if(!lensCorner || clearance(best)>clearance(lensCorner)+12)lensCorner=best;
    }
    lens.style.width=size+"px";lens.style.height=size+"px";
    lens.style.left=(lensCorner.x-size/2)+"px";
    lens.style.top=(lensCorner.y-size/2)+"px";
    lens.hidden=false;
    drawLens(p,rect,size);
    lastLensPaint=performance.now();
  }
  function drawLens(p:Point,rect:Geometry,size:number) {
    const preview=$("aimSample") as HTMLCanvasElement,source=canvas.hidden?player:canvas;
    const width=source===player?player.videoWidth:canvas.width,height=source===player?player.videoHeight:canvas.height;
    const dpr=Math.min(3,globalThis.devicePixelRatio||1),pixelSize=Math.max(1,Math.round(size*dpr));
    if(preview.width!==pixelSize||preview.height!==pixelSize)preview.width=preview.height=pixelSize;
    const ctx=preview.getContext?.("2d");
    if(!ctx||!width||!height)return;
    const w=size*width/rect.width/AIM_SCALE,h=size*height/rect.height/AIM_SCALE;
    const left=p.x*width-w/2,top=p.y*height-h/2;
    const l=clamp(left,0,width),t=clamp(top,0,height),r=clamp(left+w,0,width),b=clamp(top+h,0,height);
    ctx.clearRect(0,0,pixelSize,pixelSize);
    if(r<=l||b<=t)return;
    try{ctx.drawImage(source,l,t,r-l,b-t,(l-left)/w*pixelSize,(t-top)/h*pixelSize,(r-l)/w*pixelSize,(b-t)/h*pixelSize);}
    catch{/* Safari ilk kare hazır değilse hedef işareti yine gerçek konumda. */}
  }
  function setPrecision(enabled:boolean) {
    precisionMode=enabled;
    $("precision").classList.toggle("active",enabled);
    $("precision").setAttribute?.("aria-pressed",String(enabled));
    if(!enabled)hideAim();
  }
  let restoreZoom:number|undefined,
    zoomScale = 1,
    pinch:Pinch|null = null,
    blockSingle = false,
    touchPairState:Pair|null = null;
  const pointers = new Map<number,Point>();
  const physicalKeys=new Set<string>();
  let virtualDeleteHeld=false;
  function pairFromTouches(list:TouchList|Touch[]|null|undefined):Pair|null {
    if (!list || list.length < 2) return null;
    const a = list[0],
      b = list[1];
    if(!a||!b)return null;
    return {
      distance: Math.max(
        1,
        Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
      ),
      mid: {
        clientX: (a.clientX + b.clientX) / 2,
        clientY: (a.clientY + b.clientY) / 2,
      },
    };
  }
  function pair() {
    if (touchPairState) return touchPairState;
    const [a, b] = [...pointers.values()];
    return a && b
      ? {
          distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
          mid: { clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 },
        }
      : null;
  }
  function applyZoom(scale:number, focus:Cursor|null = null, anchor:Point|null = null) {
    const viewport = $("viewport"),
      img = $("screen"),
      rect = viewport.getBoundingClientRect();
    const ratio = img.naturalWidth / img.naturalHeight;
    if (!ratio || !rect.width || !rect.height) return;
    focus = focus || {
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
    };
    anchor = anchor || norm(focus, true);
    if (!anchor) return;
    zoomScale = clamp(scale, 1, MAX_ZOOM);
    if (zoomScale < 1.015) zoomScale = 1;
    const zoom = zoomScale > 1;
    if (zoom) requestSharp();
    viewport.classList.toggle("zoom", zoom);
    $("zoom").classList.toggle("active", zoom);
    $("zoomValue").textContent = zoom ? zoomScale.toFixed(1) + "×" : "2×";
    $("hint").textContent = zoom
      ? "Yana sürükle: gez · Dikey: kaydır · İki parmak: serbest gez"
      : "Dokun: tıkla · Basılı tut: sürükle · Kaydır: gez";
    if (zoom) {
      const baseWidth = Math.min(
        viewport.clientWidth || rect.width,
        (viewport.clientHeight || rect.height) * ratio,
      );
      img.style.width = baseWidth * zoomScale + "px";
      img.style.height = (baseWidth * zoomScale) / ratio + "px";
      const g = imageGeometry();
      if (g) {
        viewport.scrollLeft += g.left + anchor.x * g.width - focus.clientX;
        viewport.scrollTop += g.top + anchor.y * g.height - focus.clientY;
      }
    } else {
      img.style.width = "";
      img.style.height = "";
      viewport.scrollLeft = 0;
      viewport.scrollTop = 0;
    }
    updateFocus();
  }
  let selection:{point:Point;timer:Timer}|null = null;
  function clearHold(g:Gesture|null) {
    if (!g) return;
    clearTimeout(g.hold??undefined);
    g.hold = null;
  }
  function dropSelection(release = true) {
    const held = selection;
    if (!held) return;
    selection = null;
    clearInterval(held.timer);
    screenBox.classList.toggle("holding", false);
    $("releaseDrag").hidden = true;
    if (release) send({ kind: "dragEnd", ...held.point });
  }
  $("releaseDrag").onclick = () => cancelAll();
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (selection && !screenBox.contains(e.target as Node|null)) cancelAll();
    },
    true,
  );
  function startWordDrag(g:Gesture) {
    const anchor=g.wordAnchor;
    if (!anchor || g.dragging || gesture!==g || document.hidden || blockSingle || pointers.size>1) return;
    clearHold(g);
    priorTap=null;
    if (send({kind:"dragStart",clicks:2,...anchor}) === false) return cancelAll();
    g.point=anchor;
    g.mode="drag";
    g.dragging=true;
    g.keepAlive=setInterval(()=>{
      if (document.hidden || send({kind:"dragHold"})===false) cancelAll();
    },1000);
  }
  function armHold(g:Gesture) {
    if (g.mode !== "tap" || g.type !== "touch") return;
    if (selection) {
      g.mode = "drag";
      g.dragging = true;
      return;
    }
    if (priorTap?.type==="touch" && g.downAt-priorTap.time<=420 &&
        Math.hypot((g.point.x-priorTap.point.x)*g.geometry.width,
                   (g.point.y-priorTap.point.y)*g.geometry.height)<=14) {
      g.wordAnchor=priorTap.point;
      g.hold=setTimeout(()=>startWordDrag(g),180);
      return;
    }
    g.hold = setTimeout(() => {
      if (
        gesture !== g ||
        g.scrolling ||
        document.hidden ||
        blockSingle ||
        pointers.size !== 1 ||
        !pointers.has(g.id)
      )
        return;
      if (send({ kind: "dragStart", ...g.point }) === false) return;
      g.mode = "drag";
      g.dragging = true;
      screenBox.classList.toggle("holding", true);
      $("releaseDrag").hidden = false;
      selection = {
        point: g.point,
        timer: setInterval(() => {
          if (document.hidden || send({ kind: "dragHold" }) === false)
            cancelAll();
        }, 1000),
      };
    }, 400);
  }
  function finishDrag(g:Gesture|null, point?:Point|null) {
    clearHold(g);
    clearInterval(g?.keepAlive);
    if (selection) {
      dropSelection();
      return;
    }
    if (!g?.dragging) return;
    g.dragging = false;
    send({ kind: "dragEnd", ...(point || g.current || g.point) });
  }
  // The Mac accepts a discrete Control+arrow shortcut. Keep the drag local
  // until the last finger lifts, so reversing or cancelling costs no round trip.
  let spaceSwipe:SpaceSwipe|null = null;
  function centroid(points: (Cursor|Point)[]) {
    let x = 0, y = 0;
    for (const p of points) {
      x += "clientX" in p ? p.clientX : p.x;
      y += "clientY" in p ? p.clientY : p.y;
    }
    return { clientX: x / points.length, clientY: y / points.length };
  }
  function beginThree(points:(Cursor|Point)[], native:boolean) {
    if (spaceSwipe?.count === 3) {
      if (native) spaceSwipe.native = true;
      return;
    }
    endSpaceSwipe(false);
    finishDrag(gesture);
    hideAim();
    priorTap = gesture = pinch = touchPairState = null;
    blockSingle = true;
    spaceSwipe = { count: 3, start: centroid(points), native };
  }
  function previewSpace(point:Cursor) {
    const g = spaceSwipe;
    if (!g || g.lifting) return;
    const dx = point.clientX - g.start.clientX;
    const dy = point.clientY - g.start.clientY;
    const viewport = $("viewport"), cue = $("spaceCue");
    const threshold = clamp(viewport.clientWidth * 0.105, 36, 72);
    const horizontal = Math.abs(dx) > Math.abs(dy) * 1.15;
    const amount = horizontal ? Math.abs(dx) : 0;
    g.key = amount >= threshold ? (dx < 0 ? "right" : "left") : null;
    const limit = viewport.clientWidth * 0.34;
    const offset = Math.sign(dx) * limit * Math.tanh(amount / limit);
    viewport.style.transition = "none";
    viewport.style.transform = offset ? "translate3d(" + offset + "px,0,0)" : "";
    cue.hidden = amount < 8;
    cue.classList.toggle("ready", !!g.key);
    cue.style.left = dx > 0 ? "0" : "";
    cue.style.right = dx < 0 ? "0" : "";
    cue.style.width = Math.abs(offset) + "px";
    cue.textContent = dx < 0 ? "→" : "←";
  }
  function endSpaceSwipe(commit:boolean) {
    if (!spaceSwipe) return;
    const { key } = spaceSwipe;
    spaceSwipe = null;
    const viewport = $("viewport");
    $("spaceCue").hidden = true;
    viewport.style.transition = "";
    viewport.style.transform = "";
    if (commit && key && !document.hidden) shortcut(key);
  }
  function liftSpaceFinger(remaining:number) {
    if(spaceSwipe)spaceSwipe.lifting = true;
    pinch = touchPairState = null;
    if (!remaining) {
      endSpaceSwipe(true);
      blockSingle = false;
    }
  }
  function beginPinch() {
    priorTap = null;
    // Two fingers arriving together target the midpoint. With a deliberate
    // stagger the first finger acts as a pointer and the second as a button.
    const aimed =
      gesture && !gesture.precision && !gesture.scrolling && performance.now() - gesture.downAt >= 145
        ? gesture
        : null;
    const releasing = Boolean(selection || gesture?.dragging);
    finishDrag(gesture);
    const p = pair();
    if (!p) return;
    const scrolled = Boolean(gesture?.scrolling), wasAiming=Boolean(gesture?.precision);
    hideAim();
    gesture = null;
    blockSingle = true;
    pinch = {
      moved: releasing || scrolled || wasAiming,
      aimed,
      start: p.mid,
      prev: p.mid,
      started: performance.now(),
      first: [...pointers.values()],
      sentAt: -Infinity,
      distance: p.distance,
      scale: zoomScale,
      anchor: norm(p.mid, true),
    };
  }
  function updatePinch(finish = false) {
    const p = pair(),
      g = pinch;
    if (!p || !g?.anchor || (!touchPairState && pointers.size !== 2)) return;
    const dx = p.mid.clientX - g.start.clientX,
      dy = p.mid.clientY - g.start.clientY;
    const spread = Math.abs(p.distance - g.distance);
    // Pointer moves arrive one finger at a time. Touch moves already contain
    // both fingers, so only the pointer path waits for the second finger.
    if (!g.kind) {
      // Ignore small changes in spacing as the second finger lands.
      // Keep tolerances in screen pixels, independent of desktop zoom.
      const close = g.distance < 85;
      const slop = close ? 17 : 12;
      const separation = close ? 26 : 20;
      if (Math.hypot(dx, dy) >= slop || spread >= separation) g.moved = true;
      if (!touchPairState && !finish) {
        const moved = [...pointers.values()].map((v, i) =>
          g.first[i] ? Math.hypot(v.x - g.first[i].x, v.y - g.first[i].y) : 0,
        );
        if (moved.length < 2 || Math.min(...moved) < 2) return;
      }
      const travel = Math.hypot(dx, dy);
      // Safari can report one finger a frame before the other. A single
      // moving finger changes spacing by at most twice the midpoint travel.
      // Wait for opposing motion before locking into zoom.
      if (spread >= separation && spread > 2 * travel + 5) g.kind = "pinch";
      else if (travel >= slop) {
        if (!finish && spread >= 20 && spread > 1.6 * travel && travel < 32)
          return;
        g.horizontal = Math.abs(dx) > Math.abs(dy);
        g.kind =
          g.scale > 1
            ? "pan"
            : g.horizontal
              ? prefs.horizontal
              : prefs.vertical;
      } else return;
    }
    if (g.kind === "spaces") {
      spaceSwipe ??= { count: 2, start: g.start, native: !!touchPairState };
      previewSpace(p.mid);
    } else if (g.kind === "pinch") {
      applyZoom((g.scale * p.distance) / g.distance, p.mid, g.anchor);
      recordCenter();
    } else if (g.kind === "pan") {
      $("viewport").scrollLeft -= p.mid.clientX - g.prev.clientX;
      $("viewport").scrollTop -= p.mid.clientY - g.prev.clientY;
      g.prev = p.mid;
      recordCenter();
    } else if (g.kind === "scroll") {
      const now = performance.now();
      if (!finish && now - g.sentAt < MOVE_INTERVAL) return;
      const speed = sensitivity();
      const x = clamp(
        Math.round((p.mid.clientX - g.prev.clientX) * speed),
        -720,
        720,
      );
      const y = clamp(
        Math.round((p.mid.clientY - g.prev.clientY) * speed),
        -720,
        720,
      );
      if (!x && !y) return;
      send({ kind: "scroll", ...g.anchor, dx: x, dy: y });
      g.prev = {
        clientX: g.prev.clientX + x / speed,
        clientY: g.prev.clientY + y / speed,
      };
      g.sentAt = now;
    } else if (!g.triggered && Math.abs(g.horizontal ? dx : dy) >= 36) {
      g.triggered = true;
      shortcut(
        g.kind === "windows"
          ? dy < 0
            ? "mission"
            : "windows"
          : dx > 0 ? "back" : "forward",
      );
    }
  }
  const SWIPE_THRESHOLD = 10,
    TOUCH_SCROLL_THRESHOLD = 8,
    MOVE_INTERVAL = 1000 / 65;
  let gesture:Gesture|null = null;
  let flingTimer:Timer|null = null;
  function cancelFling() {
    if (flingTimer !== null) clearTimeout(flingTimer);
    flingTimer = null;
  }
  // Safari'nin son küçük/tekrarlı pointerup örneği önceki hızlı hareketi silmemeli.
  function observeScroll(g:Gesture,e:Cursor,now:number) {
    const history=g.scrollHistory??=[{x:g.x,y:g.y,at:g.downAt}];
    const last=history.at(-1)!;
    if (Math.hypot(e.clientX-last.x,e.clientY-last.y)<1 || now<=last.at) return;
    history.push({x:e.clientX,y:e.clientY,at:now});
    while (history.length>2 && (history.length>10 || now-history[1]!.at>150)) history.shift();
  }
  function scrollVelocity(g:Gesture,now:number) {
    const history=g.scrollHistory, last=history?.at(-1);
    if(!history||!last||history.length<2||now-last.at>140)return {x:0,y:0};
    const first=history.find(p=>last.at-p.at<=150 && last.at-p.at>=12)??history.at(-2)!;
    const dt=last.at-first.at;
    if(dt<=0||dt>190)return {x:0,y:0};
    const remaining=clamp(1-Math.max(0,now-last.at-55)/120,0,1);
    return {x:g.zoom&&!g.canPan?(last.x-first.x)/Math.max(12,dt)*remaining:0,y:(last.y-first.y)/Math.max(12,dt)*remaining};
  }
  const scrollGain=(speed:number)=>1+clamp((speed-0.60)*1.25,0,1.8);
  const traceScroll=(event:string)=>live?.traceScroll?.(event);
  // Hızlı bir fiske belirgin biçimde süzülür; gecikmiş veya küçük hareket ivme üretmez.
  function startFling(g:Gesture) {
    cancelFling();
    const sample=g.scrollHistory?.at(-1), now=performance.now();
    if(g.scrollBlocked){traceScroll("input_blocked");return;}
    if(!sample||now-sample.at>140){traceScroll("release_stale");return;}
    const v=scrollVelocity(g,now), magnitude=Math.hypot(v.x,v.y);
    if(Math.hypot(sample.x-g.x,sample.y-g.y)<18||magnitude<0.44){traceScroll("release_slow");return;}
    const speed=sensitivity()/Math.max(1,zoomScale)*scrollGain(magnitude);
    let x=clamp(v.x*speed*32*1.1,-74,74),y=clamp(v.y*speed*32*1.1,-74,74),count=0;
    const deadline=now+650;
    traceScroll("fling_started");
    const tick=()=>{
      flingTimer=null;
      if(document.hidden||pointers.size||performance.now()>deadline||++count>18){traceScroll("fling_done");return;}
      const dx=Math.round(x),dy=Math.round(y);
      if((!dx&&!dy)||Math.hypot(x,y)<1.5){traceScroll("fling_done");return;}
      if(send({kind:"scroll",...g.point,dx,dy})===false){traceScroll("fling_blocked");return;}
      x*=0.85;y*=0.85;
      if(count<18)flingTimer=setTimeout(tick,32);else traceScroll("fling_done");
    };
    flingTimer=setTimeout(tick,32);
  }
  function scrollGesture(e:Cursor & {pointerId:number}, finish = false) {
    const g = gesture;
    if (!g || g.id !== e.pointerId || g.mode !== "tap" || g.type === "mouse")
      return false;
    const dx = e.clientX - g.x,
      dy = e.clientY - g.y;
    if (!g.scrolling) {
      // Eksen bir kez seçilir; yerel yatay görüntü taşıma eskisi gibi kalır.
      g.canPan = g.zoom && $("viewport").scrollWidth > $("viewport").clientWidth;
      g.pan = g.canPan && Math.abs(dx) > Math.abs(dy);
      const threshold = g.pan ? SWIPE_THRESHOLD : TOUCH_SCROLL_THRESHOLD;
      if (g.zoom) {
        if (Math.hypot(dx, dy) < threshold) return false;
      } else if (Math.abs(dy) < threshold || Math.abs(dy) < Math.abs(dx))
        return false;
      clearHold(g);
      priorTap = null;
      g.scrolling = true;
      // Dokunmayı tıklamadan ayıran ölü mesafeyi ani bir kaydırma olarak gönderme.
      const length = Math.hypot(dx, dy);
      const offset = g.pan ? 0 : Math.min(1, threshold / Math.max(1, length));
      g.sentX = g.x + dx * offset;
      g.sentY = g.y + dy * offset;
    }
    if (g.pan) {
      $("viewport").scrollLeft -= e.clientX - g.sentX;
      recordCenter();
      g.sentX = e.clientX;
      return true;
    }
    const now = performance.now();
    observeScroll(g,e,now);
    if (finish || now - g.sentAt >= MOVE_INTERVAL) {
      // Yavaş hareket doğrusal, hızlı hareket daha güçlü; zoom farklılığı dengelenir.
      const v=scrollVelocity(g,now);
      const speed=sensitivity()/Math.max(1,zoomScale)*scrollGain(Math.hypot(v.x,v.y));
      const pixelsY = clamp(
        Math.round((e.clientY - g.sentY) * speed),
        -720,
        720,
      );
      const pixelsX =
        g.zoom && !g.canPan
          ? clamp(Math.round((e.clientX - g.sentX) * speed), -720, 720)
          : 0;
      if (pixelsX || pixelsY) {
        if (send({ kind: "scroll", ...g.point, dx: pixelsX, dy: pixelsY }) === false) g.scrollBlocked=true;
        g.sentX += pixelsX / speed;
        g.sentY += pixelsY / speed;
        g.sentAt = now;
      }
    }
    return true;
  }
  const motion = desktopMotion((event) => send(event));
  // The capture already contains the Mac cursor. Only suppress the local
  // arrow over actual pixels, never in letterbox margins or panel menus.
  let localCursor=false;
  function remoteCursor(over:boolean) {
    screenBox.classList.toggle("remoteCursor",over && !localCursor && !!frameWait.hidden);
  }
  screenBox.addEventListener("pointerleave",()=>remoteCursor(false));
  screenBox.addEventListener("pointerenter",e=>{
    if(e.pointerType==="mouse")remoteCursor(!!norm(e));
  });
  screenBox.addEventListener("keydown", (e) => {
    physicalKeys.add(e.code||e.key);
    cancelFling();
    if (document.activeElement !== screenBox || document.hidden || keyboardOpen()) return;
    if (e.key === "Enter" && (!explicitReturn(e) || pendingBoard || pendingEdit)) {
      e.preventDefault();
      return;
    }
    if (e.shiftKey && e.key === "Escape") {
      e.preventDefault();
      cancelAll();
      localCursor=true;
      remoteCursor(false);
      screenBox.blur();
      return;
    }
    if (e.key === "Escape" && document.fullscreenElement) return;
    const command = desktopKey(e);
    if (!command) return;
    e.preventDefault();
    if (e.repeat && command.kind === "shortcut") return;
    send(command);
  });
  screenBox.addEventListener("compositionend", (e) => {
    if (document.activeElement === screenBox && !document.hidden && !keyboardOpen()
        && e.data && e.data.length <= 512) send({kind:"text", text:e.data});
  });
  screenBox.addEventListener("contextmenu", (e) => e.preventDefault());
  screenBox.addEventListener("keyup",e=>physicalKeys.delete(e.code||e.key));
  screenBox.addEventListener("blur",()=>physicalKeys.clear());
  screenBox.addEventListener("wheel", (e) => {
    cancelFling();
    const point = norm(e);
    if (localCursor || !frameWait.hidden || !point || document.hidden || pointers.size) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? screenBox.clientHeight : 1;
    const x = e.deltaX * unit, y = e.deltaY * unit;
    if (e.ctrlKey) {
      applyZoom(zoomScale * Math.exp(-y * 0.005), e, point);
      recordCenter();
    } else if (e.altKey && zoomScale > 1) {
      $("viewport").scrollLeft += x;
      $("viewport").scrollTop += y;
      recordCenter();
    } else {
      const horizontal = e.shiftKey && !x;
      motion.queue("scroll", point, horizontal ? -y : -x, horizontal ? 0 : -y);
    }
  }, {passive:false});
  document.addEventListener("pointerdown",cancelFling,true);
  document.addEventListener("keydown",cancelFling,true);
  $("screen").addEventListener("pointerdown", (e) => {
    if (!frameWait.hidden) return;
    cancelFling();
    const mouse = e.pointerType === "mouse";
    if (mouse && (!e.isPrimary || pointers.size || (e.button !== undefined && ![0,2].includes(e.button)))) return;
    motion.cancel();
    if (selection && mouse) cancelAll();
    if (!mouse && gesture?.type === "mouse") cancelAll();
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    $("screen").setPointerCapture(e.pointerId);
    e.preventDefault();
    if (pointers.size >= 2) {
      if (pointers.size > 3) return cancelAll();
      if (pointers.size === 3) return beginThree([...pointers.values()], false);
      if (spaceSwipe) return;
      if (!pinch) beginPinch();
      return;
    }
    if (blockSingle) return;
    const geometry = imageGeometry();
    const point = norm(e, false, geometry);
    if (!point || !geometry) return;
    if (mouse && !keyboardOpen()) {
      localCursor=false;
      remoteCursor(true);
      screenBox.focus?.({preventScroll:true});
    }
    gesture = {
      geometry,
      downAt: performance.now(),
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      point,
      mode: mouse ? (e.button === 2 || (e.ctrlKey && /Mac/.test(navigator.platform)) ? "right" : "tap") : mode,
      type: e.pointerType,
      precision: e.pointerType==="touch" && mode==="tap" && precisionMode && !selection,
      zoom: zoomScale > 1,
      scrolling: false,
      sentX: e.clientX,
      sentY: e.clientY,
      sentAt: -Infinity,
    };
    if (gesture.precision) {
      priorTap=null;
      // Use the visible picture only, excluding letterboxing and clipped zoom.
      const view=$("viewport").getBoundingClientRect();
      const left=Math.max(view.left,geometry.left), top=Math.max(view.top,geometry.top);
      const right=Math.min(view.left+view.width,geometry.left+geometry.width);
      const bottom=Math.min(view.top+view.height,geometry.top+geometry.height);
      gesture.aimBounds={left, top, width:right-left, height:bottom-top};
      // A diagonal sweep from a corner can start with a vertical sample.
      // Reserve the corners for aiming so it never turns into a scroll.
      const corner=Math.min(44,(right-left)*.18,(bottom-top)*.22);
      gesture.aimLocked=Math.min(e.clientX-left,right-e.clientX)<=corner &&
        Math.min(e.clientY-top,bottom-e.clientY)<=corner;
      showAim(gesture,e);
      return;
    }
    if (fieldProbeSupported && mobileKeyboard() && !mouse && mode==="tap" && e.isTrusted && !keyboardOpen()) {
      fieldProbeID = fieldProbeID % 2147483647 + 1;
      gesture.fieldProbeID=fieldProbeID;
      send({kind:"fieldProbe",probeID:fieldProbeID,...point});
    }
    armHold(gesture);
  });
  $("screen").addEventListener("pointermove", (e) => {
    if (e.pointerType === "mouse" && !pointers.size && !e.buttons && !selection && !document.hidden) {
      const point = norm(e);
      remoteCursor(!!point);
      if (point && !localCursor && frameWait.hidden) motion.queue("move", point);
      return;
    }
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (spaceSwipe?.count === 3 || spaceSwipe?.lifting) {
      if (!spaceSwipe.native && pointers.size === 3)
        previewSpace(centroid([...pointers.values()]));
      e.preventDefault();
      return;
    }
    if (touchPairState) {
      e.preventDefault();
      return;
    }
    if (pointers.size >= 2) {
      updatePinch();
      e.preventDefault();
      return;
    }
    if (blockSingle || !gesture || gesture.id !== e.pointerId) return;
    const g = gesture;
    if (g.precision) {
      e.preventDefault();
      if (!geometryStable(g.geometry,imageGeometry())) return cancelAll();
      if (!precisionSwipe(g,e)) {showAim(g,e);return;}
    }
    if (g.wordAnchor && !g.dragging) {
      if (Math.hypot(e.clientX-g.x,e.clientY-g.y)<5) return;
      startWordDrag(g);
      if (!g.dragging) return;
    }
    if (
      g.hold &&
      !g.dragging &&
      Math.hypot(e.clientX - g.x, e.clientY - g.y) >= SWIPE_THRESHOLD
    )
      clearHold(g);
    if (g.type === "mouse" && g.mode === "tap" && Math.hypot(e.clientX-g.x,e.clientY-g.y) >= 4)
      g.mode = "drag";
    if (g.mode === "drag") {
      if (g.type==="mouse") remoteCursor(!!norm(e,false,g.geometry));
      if (selection && !g.moved) {
        if (Math.hypot(e.clientX - g.x, e.clientY - g.y) < 6) return;
        g.moved = true;
      }
      const t = performance.now();
      if (!g.dragging) {
        if (Math.hypot(e.clientX - g.x, e.clientY - g.y) < 3) return;
        if (send({ kind: "dragStart", ...g.point }) === false) return cancelAll();
        g.dragging = true;
        g.keepAlive = setInterval(() => {
          if (gesture === g && send({kind:"dragHold"}) === false) cancelAll();
        }, 1000);
      }
      if (t - g.sentAt >= MOVE_INTERVAL) {
        g.current = norm(e, true)??undefined;
        if (!g.current) return;
        if (selection) selection.point = g.current;
        g.sentAt = t;
        send({ kind: "dragMove", ...g.current });
      }
      e.preventDefault();
      return;
    }
    if (scrollGesture(e)) e.preventDefault();
  });
  function cancelAll() {
    physicalKeys.clear();
    cancelFling();
    motion.cancel();
    endSpaceSwipe(false);
    priorTap = null;
    finishDrag(gesture);
    hideAim();
    gesture = pinch = null;
    touchPairState = null;
    pointers.clear();
    blockSingle = false;
  }
  function finishPair() {
    updatePinch(true);
    const g = pinch;
    if (!g?.anchor || g.kind || g.moved || performance.now() - g.started > 480)
      return;
    g.kind = "right";
    if (send({ kind: "right", ...(g.aimed?.point ?? g.anchor) }) === false)
      return;
    const ring = $("rightFeedback");
    if (ring?.animate) {
      const rect = $("viewport").getBoundingClientRect();
      ring.style.left = (g.aimed?.x ?? g.start.clientX) - rect.left + "px";
      ring.style.top = (g.aimed?.y ?? g.start.clientY) - rect.top + "px";
      ring.animate(
        [
          { transform: "translate(-50%, -50%) scale(.55)", opacity: 1 },
          { transform: "translate(-50%, -50%) scale(1.35)", opacity: 0 },
        ],
        { duration: 340, easing: "ease-out" },
      );
    }
    fieldChanged();
  }
  function finishTouchPinch(e:TouchEvent) {
    if (spaceSwipe?.native) {
      if (e.cancelable) e.preventDefault();
      liftSpaceFinger(e.touches.length);
      return;
    }
    if (!e.touches.length && !pointers.size) blockSingle = false;
    if (!touchPairState && !pinch) return;
    if (e.cancelable) e.preventDefault();
    if (pinch) finishPair();
    touchPairState = null;
    pinch = null;
    if (!e.touches.length) blockSingle = false;
  }
  $("viewport").addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length < 2) return;
      if (e.touches.length > 3) return cancelAll();
      if (e.touches.length === 3) {
        e.preventDefault();
        beginThree(Array.from(e.touches), true);
        return;
      }
      if (spaceSwipe) spaceSwipe.native = true;
      touchPairState = pairFromTouches(e.touches);
      if (!pinch) beginPinch();
      e.preventDefault();
    },
    { passive: false },
  );
  $("viewport").addEventListener(
    "touchmove",
    (e) => {
      if (e.touches.length < 2) return;
      if (e.touches.length > 3) return cancelAll();
      if (spaceSwipe?.count === 3 || spaceSwipe?.lifting) {
        e.preventDefault();
        if (e.touches.length === 3) previewSpace(centroid(Array.from(e.touches)));
        return;
      }
      if (e.touches.length === 3) return;
      if (spaceSwipe) spaceSwipe.native = true;
      touchPairState = pairFromTouches(e.touches);
      if (!pinch) beginPinch();
      updatePinch();
      e.preventDefault();
    },
    { passive: false },
  );
  $("viewport").addEventListener("touchend", finishTouchPinch, {
    passive: false,
  });
  $("viewport").addEventListener("touchcancel", cancelAll);
  globalThis.addEventListener?.("blur", () => {cacheFrame(true);cancelAll();});
  globalThis.addEventListener?.("pagehide", () => {
    cancelAll();
    pauseTyping();
    saveStill();
    rememberView();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      cancelAll();
      pauseTyping();
      saveStill();
      rememberView();
    }
  });
  function cancelPointer(e:PointerEvent) {
    if (!pointers.has(e.pointerId)) return;
    if (spaceSwipe && !spaceSwipe.native) return cancelAll();
    pointers.delete(e.pointerId);
    if (gesture?.id === e.pointerId) {
      finishDrag(gesture);
      hideAim();
      gesture = null;
    }
    if (touchPairState) return;
    if (pointers.size < 2) pinch = null;
    if (!pointers.size) blockSingle = false;
  }
  $("screen").addEventListener("pointercancel", cancelPointer);
  $("screen").addEventListener("lostpointercapture", cancelPointer);
  $("screen").addEventListener("pointerup", (e) => {
    if (!pointers.has(e.pointerId)) return;
    refocus();
    const g = gesture;
    const blocked = blockSingle || pointers.size >= 2;
    if (
      !touchPairState &&
      pinch &&
      pointers.size === 2 &&
      pointers.has(e.pointerId)
    ) {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      finishPair();
    }
    pointers.delete(e.pointerId);
    if (spaceSwipe) {
      if (!spaceSwipe.native) liftSpaceFinger(pointers.size);
      return;
    }
    if (touchPairState) return;
    if (pointers.size < 2) pinch = null;
    if (!pointers.size) blockSingle = false;
    if (blocked) {
      hideAim();gesture = null;
      return;
    }
    if (!g || g.id !== e.pointerId) return;
    clearHold(g);
    if(g.precision) {
      const area=$("stage").getBoundingClientRect();
      if(!geometryStable(g.geometry,imageGeometry()) || document.hidden ||
        e.clientX<area.left||e.clientX>area.left+area.width||e.clientY<area.top||e.clientY>area.top+area.height) {
        gesture=null;hideAim();return;
      }
    }
    if (g.wordAnchor && !g.dragging && Math.hypot(e.clientX-g.x,e.clientY-g.y)>=5) {
      startWordDrag(g);
      if (!g.dragging) return;
    }
    if (g.precision) precisionSwipe(g,e);
    if (!g.precision && scrollGesture(e, true)) {
      if (!g.pan) startFling(g);
      gesture = null;
      last = g.point;
      return;
    }
    gesture = null;
    const touchClick = g.type === "touch" && g.mode !== "drag";
    // Ignore small lift-off jitter so the click stays on the last visible target.
    const steady=g.precision && aimContact && Math.hypot(e.clientX-aimContact.clientX,e.clientY-aimContact.clientY)<=4;
    let end=g.precision?(steady && g.current ? g.current : aimPoint(g,e)):touchClick?releasePoint(g,e):norm(e,g.mode==="drag");
    if(g.precision)hideAim();
    if (
      g.dragging &&
      selection &&
      end &&
      (g.moved || Math.hypot(e.clientX - g.x, e.clientY - g.y) >= 6)
    ) {
      // Lift to reposition the finger. A later swipe continues the same
      // mouse-down; a tap releases at the previous endpoint without clicking.
      selection.point = end;
      if (g.current?.x !== end.x || g.current?.y !== end.y)
        send({ kind: "dragMove", ...end });
      return;
    }
    if (g.dragging) {
      finishDrag(g, g.wordAnchor && Math.hypot(e.clientX-g.x,e.clientY-g.y)<5 ? g.wordAnchor : end);
      return;
    }
    if (!end) return;
    const distance = Math.hypot(e.clientX - g.x, e.clientY - g.y);
    last = end;
    if (g.mode === "drag") {
      send({ kind: "dragStart", ...g.point });
      send({ kind: "dragEnd", ...end });
    } else if (g.precision || distance < SWIPE_THRESHOLD) {
      const tap = g.mode === "tap" && g.type === "touch";
      tapID++;
      tappedAt = performance.now();
      const twice =
        g.mode === "tap" &&
        !g.precision && priorTap &&
        tappedAt - priorTap.time <= 420 &&
        priorTap.type === g.type &&
        Math.hypot(
          (end.x - priorTap.point.x) * g.geometry.width,
          (end.y - priorTap.point.y) * g.geometry.height,
        ) <= (tap ? 14 : 5);
      if (twice && priorTap) last = end = priorTap.point;
      const sent = send({
        kind: g.mode,
        ...end,
        ...(tap ? { tapID } : {}),
        ...(twice ? { clicks: 2 } : {}),
      });
      priorTap =
        g.mode === "tap" && !g.precision && !twice && sent !== false
          ? { time: tappedAt, point: end, type: g.type }
          : null;
      trustedTap = tap && sent && e.isTrusted ? tappedAt : -Infinity;
      if (sent !== false) fieldChanged();
      if (tap && sent && e.isTrusted!==false) {
        const mapTarget=targetForTouch(fields,end,tappedAt-fieldsAt);
        // İlk noktanın prob kanıtı, yakınındaki başka bir düğmeye/editöre taşınmaz.
        const corrected=Math.hypot((end.x-g.point.x)*g.geometry.width,(end.y-g.point.y)*g.geometry.height);
        const probeType=g.probedFieldRect&&underTapPoint(g.probedFieldRect,end)
          ? g.probedFieldType : corrected<=0.75?g.probedFieldType:undefined;
        if (mapTarget && mapTarget[4]>=3 && e.isTrusted && !document.hidden && underTapPoint(mapTarget,end)
          && (g.precision||underTapPoint(mapTarget,norm(e,true,g.geometry)))) {
          window.dispatchEvent(new CustomEvent(prefs.autoMic?"mic-tap":"mic-request",{detail:mapTarget[4]}));
        } else if (probeType!==0) {
          const cached=confirmedField && tappedAt-confirmedField.at<1800 && underTapPoint(confirmedField.rect,end) && !fields.some(f=>f[4]===0&&underTapPoint(f,end)) ? confirmedField.rect[4] : null;
          const type=probeType??mapTarget?.[4]??cached;
          if (type===1||type===2) focusField(type,true,tapID);
        }
      }
    }
  });
  let trackpadScale:number|undefined|null;
  for (const event of (["gesturestart", "gesturechange", "gestureend"] as const)) {
    $("viewport").addEventListener(event, (e) => {
      e.preventDefault();
      if (event === "gestureend") { trackpadScale = null; return; }
      if (pointers.size || pinch || touchPairState || !globalThis.matchMedia?.("(any-pointer: fine)").matches) return;
      if (event === "gesturestart") trackpadScale = zoomScale;
      if (trackpadScale && finite(e.scale) && e.scale > 0) {
        const point=finite(e.clientX)&&finite(e.clientY)?{clientX:e.clientX,clientY:e.clientY}:null;
        applyZoom(trackpadScale * e.scale, point && norm(point) ? point : null);
        recordCenter();
      }
    }, {passive:false});
  }
  function setMode(m:Mode) {
    if (gesture || selection) cancelAll();
    mode = mode === m ? "tap" : m;
    if(mode!=="tap")setPrecision(false);
    $("right").classList.toggle("active", mode === "right");
    $("drag").classList.toggle("active", mode === "drag");
  }
  $("right").onclick = () => setMode("right");
  $("drag").onclick = () => setMode("drag");
  $("precision").onclick = () => {
    if (gesture || selection) cancelAll();
    const enabled=!precisionMode;mode="tap";
    $("right").classList.toggle("active",false);$("drag").classList.toggle("active",false);
    setPrecision(enabled);
    if(enabled)feedback("İnce ayar için az, karşı köşeye ulaşmak için uzun sürükle. Bırakınca tıklar.");
  };
  function pixelZoom() {
    const viewport=$("viewport");
    const {naturalWidth:w,naturalHeight:h}=screenBox;
    if (!frameWait.hidden || !w || !h) return;
    const density=(globalThis.devicePixelRatio || 1)*(globalThis.visualViewport?.scale || 1);
    const fit=Math.min(viewport.clientWidth/w,viewport.clientHeight/h);
    if (!fit) return;
    const scale=1/(fit*density);
    applyZoom(scale);
    recordCenter();
    if (scale<1) feedback("Akış ekran boyutundan küçük. Tam görünüm seçildi.");
  }
  $("zoom").onclick = () => {
    applyZoom(zoomScale > 1 ? 1 : 2);
    recordCenter();
  };
  function fitKeyboardFrame() {
    const body = document.body,
      viewport = $("viewport"),
      remote = $("remote"),
      img = $("screen");
    if (
      !body.classList.contains("typing-open") ||
      !img.naturalWidth ||
      !img.naturalHeight
    )
      return;
    const available =
      remote.clientHeight -
      (document.querySelector<HTMLElement>(".controls")?.offsetHeight??0) -
      $("typing").offsetHeight -
      (document.querySelector<HTMLElement>(".bottom")?.offsetHeight??0);
    const ideal = (viewport.clientWidth * img.naturalHeight) / img.naturalWidth;
    viewport.style.setProperty(
      "--keyboard-frame-height",
      Math.max(1, Math.min(available, ideal)) + "px",
    );
  }
  let keyboardClosing:{before:Geometry|null;height:number;width:number;started:boolean;deadline?:Timer|undefined}|null = null, closedHeight=0, closedWidth=0;
  function mobileKeyboard() { return Boolean(globalThis.visualViewport && (globalThis.navigator?.maxTouchPoints ?? 0)>0); }
  function softwareKeyboardVisible() {
    const v=globalThis.visualViewport;
    return !!v && (Math.max(closedWidth===v.width?closedHeight:0,globalThis.innerHeight||0)-v.height>115);
  }
  let keyboardCloseAnimation:Animation|null|undefined = null;
  function cancelKeyboardClosing() {
    if (keyboardClosing) clearTimeout(keyboardClosing.deadline);
    keyboardClosing=null;
    keyboardCloseAnimation?.cancel();
    keyboardCloseAnimation=null;
  }
  function finishKeyboardClosing() {
    if (!keyboardClosing) return;
    clearTimeout(keyboardClosing.deadline);
    keyboardClosing=null;
    syncVisualViewport();
  }
  function beginKeyboardClosing() {
    const v=globalThis.visualViewport;
    if (!v)return;
    const remembered=closedWidth===v.width ? closedHeight : 0;
    const target=Math.max(v.height, remembered || globalThis.innerHeight || 0);
    keyboardClosing={before:imageGeometry(),height:Math.floor(target),width:v.width,started:false};
    keyboardClosing.deadline=setTimeout(finishKeyboardClosing,500);
  }
  function syncVisualViewport() {
    const v = globalThis.visualViewport;
    if(autoKeyboard.state==="pending" && softwareKeyboardVisible()) confirmAutoKeyboard();
    if(autoKeyboard.state==="open") {
      clearTimeout(autoDismissTimer);
      if(!softwareKeyboardVisible()) autoDismissTimer=setTimeout(()=>{
        if (document.hidden || typingPaused || hasEditorContent()) return;
        if(autoKeyboard.state==="open"&&!softwareKeyboardVisible()) {traceKeyboard("viewport_dismissed");toggleTyping(false);}
      },450);
    }
    const fallback = Math.floor(globalThis.innerHeight || 0);
    const measured = Math.floor(v?.height || 0);
    let closing=keyboardClosing;
    if (closing?.started) {
      // Kapanış zaten animasyona başladı; iOS'un ara ölçümleri yeniden düzen kurmasın.
      if (!v || document.hidden || v.width!==closing.width || (measured>=closing.height-4 && Math.abs(v.offsetTop||0)<=4)) {
        clearTimeout(closing.deadline); keyboardClosing=null;
        if (v && v.width===closing.width && Math.abs(measured-closing.height)<=4 && !document.hidden) return;
        closing=null;
      } else return;
    }
    if (!closing && !keyboardOpen() && v && v.height>=120) {
      if (closedWidth!==v.width) {closedWidth=v.width;closedHeight=0;}
      closedHeight=Math.max(closedHeight,v.height);
    }
    // Kapanırken bilinen klavyesiz boyuta hemen geç; görüntüyü aynı anda FLIP ile taşı.
    // Normal geçişte iOS'un geçici sıfır yüksekliği paneli çökertmemeli.
    const height = closing ? closing.height : measured >= 120 ? measured : fallback;
    const maxTop = Math.max(0, fallback - height);
    const top =
      measured >= 120 && keyboardOpen()
        ? clamp(Math.round(v?.offsetTop || 0), 0, maxTop)
        : 0;
    document.body.classList.toggle("short-view", height > 0 && height < 300);
    if (height >= 120) {
      document.body.style.setProperty("--app-height", height + "px");
      document.body.style.setProperty("--app-top", top + "px");
    } else {
      document.body.style.removeProperty("--app-height");
      document.body.style.removeProperty("--app-top");
    }
    fitKeyboardFrame();
    const viewport = $("viewport");
    // Keep the last tapped field readable in the strip left by iOS landscape.
    if (
      keyboardOpen() &&
      viewport.clientHeight > 0 &&
      viewport.clientHeight < 250 &&
      viewport.clientWidth > 565 &&
      screenBox.naturalWidth
    ) {
      restoreZoom ??= zoomScale;
      const width =
        (viewport.clientHeight * screenBox.naturalWidth) /
        screenBox.naturalHeight;
      applyZoom(
        Math.max(restoreZoom, viewport.clientWidth / width),
        null,
        last,
      );
    } else if (restoreZoom !== undefined) {
      const original = restoreZoom;
      restoreZoom = undefined;
      applyZoom(original, null, viewCenter ?? last);
    } else if (zoomScale > 1) applyZoom(zoomScale, null, viewCenter);
    if (closing) {
      closing.started=true;
      const before=closing.before, after=imageGeometry();
      if (before && after && !globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
        const dx=before.left+before.width/2-after.left-after.width/2;
        const dy=before.top+before.height/2-after.top-after.height/2;
        const scale=before.width/after.width;
        if (Math.abs(dx)>2 || Math.abs(dy)>2 || Math.abs(scale-1)>0.01) {
          keyboardCloseAnimation=screenBox.animate?.([
            {transform:`translate(${dx}px,${dy}px) scale(${scale})`,transformOrigin:"center"},
            {transform:"none",transformOrigin:"center"},
          ],{duration:240,easing:"cubic-bezier(.25,.1,.25,1)"});
        }
      }
    }
  }
  if (globalThis.ResizeObserver) {
    // Header and controls may finish layout after the first decoded frame.
    new ResizeObserver(() => {
      if (!document.hidden && zoomScale > 1 && !pinch) syncVisualViewport();
    }).observe($("viewport"));
  }
  $("screen").addEventListener("load", fitKeyboardFrame);
  globalThis.visualViewport?.addEventListener("resize", syncVisualViewport);
  globalThis.visualViewport?.addEventListener("scroll", syncVisualViewport);
  globalThis.addEventListener?.("resize", syncVisualViewport);
  globalThis.addEventListener?.(
    "scroll",
    () => {
      if (keyboardOpen()) syncVisualViewport();
    },
    { passive: true },
  );
  // Safari can finish restoring its keyboard and viewport after pageshow.
  let settle:Timer|undefined;
  function restoreViewport() {
    if (document.hidden) return;
    clearTimeout(settle);
    syncVisualViewport();
    globalThis.requestAnimationFrame?.(syncVisualViewport);
    settle = setTimeout(syncVisualViewport, 350);
  }
  globalThis.addEventListener?.("pageshow", restoreViewport);
  globalThis.addEventListener?.("focus", restoreViewport);
  document.addEventListener("visibilitychange", restoreViewport);

  const editor = $("text");
  const segments =
    typeof Intl.Segmenter === "function"
      ? new Intl.Segmenter("tr", { granularity: "grapheme" })
      : null;
  const letters = (value:string) =>
    segments
      ? Array.from(segments.segment(value), (s) => s.segment)
      : Array.from(value);
  const SENTINEL_CHAR = "\u200b",
    SENTINEL = SENTINEL_CHAR.repeat(16);
  let shadow:string[] = [], shadowText = "",
    cursor = 0,
    privateMode = false,
    automaticPrivacyTap:number|null = null,
    blurTimer:Timer|undefined;
  $("copyDraft").onclick = async () => {
    if (!draftOnly || privateMode) return;
    const value = editor.value.split(SENTINEL_CHAR).join("");
    if (!value) return;
    const revision = fieldRevision;
    try {
      await navigator.clipboard.writeText(value);
      if (revision === fieldRevision) feedback("Taslak kopyalandı.");
    } catch {
      if (revision === fieldRevision) {
        refocus();
        editor.select();
        feedback("Seçili taslağı kopyalamak için basılı tut.");
      }
    }
  };
  // Only guarded range edits and pastes need a round trip. Keep
  // subsequent changes in the actual textarea, then diff its latest value once.
  let editAckSupported = false, pasteAckSupported = false, nextEditID = 0, fieldRevision = 0, draftOnly = false;
  let typingPaused = false;
  let selectionRecovery: {id:number; before:string; at:number; timer:Timer} | null = null;
  let pasteRecovery: {
    lateID:number|undefined; boardID:number|undefined; revision:number; largeDraft:string|undefined;
  } | null = null;
  function acceptVisiblePaste() {
    if (!pasteRecovery || pasteRecovery.revision !== fieldRevision || !draftOnly || composing ||
        pendingEdit || typingPaused || document.hidden || !keyboardOpen() || privateMode ||
        editor.value !== (pasteRecovery.largeDraft ?? shadowText)) return;
    // The user confirmed the exact visible mirror, or its original receipt
    // arrived late. Never replay the text, a caret move, or a queued Enter.
    if (pasteRecovery.largeDraft !== undefined) {
      // Like an immediately verified large paste, start a fresh bounded mirror.
      resetTextBuffer();
      refocus();
      return;
    }
    clearSelectionRecovery();
    draftOnly = false;
    $("draftWarning").hidden = true;
    const offset = shadow.slice(0,cursor).join("").length;
    editor.setSelectionRange(offset,offset);
    refocus();
  }
  $("confirmPaste").onclick = acceptVisiblePaste;
  function clearSelectionRecovery() {
    if (selectionRecovery) clearTimeout(selectionRecovery.timer);
    selectionRecovery = null;
    pasteRecovery = null;
    $("confirmPaste").hidden = true;
    $("draftWarning").classList.toggle("confirming",false);
    $("finishDelete").hidden = true;
    $("draftReason").textContent = "Taslak korundu. Kopyalayıp Mac’teki alanı yeniden seç.";
  }
  $("finishDelete").onclick = () => {
    const prior = selectionRecovery;
    if (!prior || !draftOnly || composing || pendingEdit || typingPaused || document.hidden ||
        editor.value !== prior.before || !keyboardOpen() || privateMode) return;
    clearSelectionRecovery();
    // This command can only finish the original, still-selected range.
    // The helper discards its one-use reference on any intervening input.
    const id = waitForEdit(true, "edit", prior);
    if (!send({kind:"finishDelete",editID:id,previousID:prior.id})) {
      cancelEdit();
      return;
    }
    draftOnly = false;
    $("draftWarning").hidden = true;
    editor.value = shadowText || SENTINEL;
    const offset = shadowText ? shadow.slice(0,cursor).join("").length : SENTINEL.length;
    editor.setSelectionRange(offset,offset);
    refocus();
  };
  let pendingEdit: {
    id: number; before: string; at: number; restore: boolean; timer: Timer;
    source: "edit"|"paste"|"clipboard"; queuedPaste: boolean; lookup: Timer|undefined;
    boardID?:number; largeDraft?:string;
    replacement?:boolean;
  } | null = null;
  function clearEditor() {
    composing = false;
    shadow = [];
    shadowText = "";
    cursor = 0;
    editor.value = SENTINEL;
    editor.setSelectionRange?.(SENTINEL.length, SENTINEL.length);
  }
  function cancelEdit() {
    if (pendingEdit) {
      clearTimeout(pendingEdit.timer);
      clearTimeout(pendingEdit.lookup);
    }
    pendingEdit = null;
  }
  function resetTextBuffer() {
    clearSelectionRecovery();
    fieldRevision++;
    typingPaused = false;
    cancelEdit();
    draftOnly = false;
    $("draftWarning").hidden = true;
    clearEditor();
  }
  function hasEditorContent() {
    return !!(composing || pendingEdit || shadowText || draftOnly || (editor.value && editor.value !== SENTINEL));
  }
  function pauseTyping(replacing=false) {
    if (selectionRecovery || pasteRecovery) clearSelectionRecovery();
    clearTimeout(blurTimer);
    clearTimeout(autoDismissTimer);
    if (autoKeyboard.state === "pending" || (keyboardOpen() && privateMode)) {
      toggleTyping(false);
      return;
    }
    if (!keyboardOpen()) return;
    if (!typingPaused) fieldRevision++;
    typingPaused = true;
    // Safari may close the system keyboard without an explicit dismissal.
    // Keep the visible panel editor available for the next user gesture.
    autoKeyboard.clear();
    if (pendingEdit) {
      pendingEdit.queuedPaste = false;
      // Clipboard abort restores large drafts in pasteTarget's completion.
      if (replacing && pendingEdit.source !== "clipboard") finishEdit(pendingEdit.id, false);
    }
  }
  function resumeTyping() {
    typingPaused = false;
    // No replay of a composition, selection, or keystrokes made while the
    // desktop was hidden. The next real user edit continues a clean mirror.
    if (composing || editor.value.split(SENTINEL_CHAR).join("") !== shadowText) {
      composing = false;
      if (!draftOnly) traceKeyboard("draft_resume");
      keepDraft();
    } else if (!shadowText && !draftOnly && !pendingEdit) {
      clearEditor();
    }
  }
  function waitForEdit(restore:boolean, source:"edit"|"paste"|"clipboard"="edit", prior?:{before:string; at:number}) {
    nextEditID = nextEditID % 2147483647 + 1;
    const id = nextEditID;
    pendingEdit = {
      id, before:prior?.before ?? shadowText, at:prior?.at ?? cursor, restore, source, queuedPaste:false,
      lookup:source === "clipboard" ? undefined : setTimeout(() => {
        if (pendingEdit?.id === id && !typingPaused) live?.checkReceipt?.(source,id);
      },1800),
      timer:setTimeout(() => {
        if (source === "paste") traceKeyboard("paste_timeout");
        finishEdit(id, false, false, true);
      }, source === "clipboard" ? 12500 : 3500),
    };
    return id;
  }
  function keepDraft() {
    if (privateMode) {
      clearEditor();
      feedback("Gönderilemedi. Bağlantıyı kontrol et.");
      return false;
    }
    draftOnly = true;
    $("draftWarning").hidden = false;
    return false;
  }
  function finishEdit(id:number, accepted:boolean, canFinishDelete=false, timedOut=false) {
    const edit = pendingEdit;
    if (!edit || edit.id !== id) return;
    cancelEdit();
    if (!accepted) {
      // If the user has typed since dispatch, their newer draft takes priority.
      // Do not guess at the caret or replay an ambiguous edit on timeout.
      if (!composing && edit.restore && editor.value === (shadowText || SENTINEL)) {
        editor.value = edit.before || SENTINEL;
        const offset = edit.before ? letters(edit.before).slice(0,edit.at).join("").length : SENTINEL.length;
        editor.setSelectionRange(offset, offset);
        if (canFinishDelete && edit.source === "edit" && edit.before && !privateMode &&
            keyboardOpen() && !typingPaused && !document.hidden) {
          selectionRecovery = {id, before:edit.before, at:edit.at, timer:setTimeout(clearSelectionRecovery,14000)};
          $("draftReason").textContent = "Mac’te metin seçili kaldıysa silmeyi tamamla.";
          $("finishDelete").hidden = false;
        }
      }
      if (!edit.before && editor.value === SENTINEL) {
        clearEditor();
        return;
      }
      if (edit.source !== "edit" && !composing && !typingPaused && !document.hidden &&
          keyboardOpen() && !privateMode && editor.value && editor.value === (edit.largeDraft ?? shadowText)) {
        pasteRecovery = {revision:fieldRevision, lateID:timedOut && edit.source === "paste" ? id : undefined,
          boardID:edit.boardID, largeDraft:edit.largeDraft};
        $("draftWarning").classList.toggle("confirming",true);
        $("draftReason").textContent = "Metin Mac’te görünüyor mu?";
        $("confirmPaste").hidden = false;
      }
      keepDraft();
      return;
    }
    if (typingPaused || document.hidden) {
      if (editor.value.split(SENTINEL_CHAR).join("") !== shadowText) keepDraft();
      return;
    }
    if (composing) return;
    if (flushText(edit.queuedPaste,edit.replacement) === false) return;
    syncCaret();
  }
  function keyboardOpen() {
    return !$("typing").hidden && autoKeyboard.state!=="pending";
  }
  function refocus() {
    if (!keyboardOpen()) return;
    clearTimeout(blurTimer);
    if (document.activeElement !== editor)
      editor.focus({ preventScroll: true });
  }
  function toggleTyping(visible:boolean) {
    if (visible) cancelKeyboardClosing();
    else tapID++;
    clearTimeout(blurTimer);
    const smoothClose = !visible && keyboardOpen() && mobileKeyboard() && softwareKeyboardVisible() && !document.hidden;
    clearTimeout(autoKeyboardTimer);clearTimeout(autoDismissTimer);autoKeyboard.clear();
    document.body.classList.toggle("keyboard-pending",false);
    if (smoothClose) beginKeyboardClosing();
    $("typing").hidden = !visible;
    document.body.classList.toggle("typing-open", visible);
    $("keyboard").classList.toggle("active", visible);
    $("keyboard").setAttribute?.("aria-pressed", String(visible));
    resetTextBuffer();
    if (visible) refocus();
    else editor.blur();
    restoreViewport();
  }
  $("keyboard").onclick = () => toggleTyping(!keyboardOpen());
  $("hideKeyboard").onclick = () => toggleTyping(false);
  function togglePrivacy() {
    automaticPrivacyTap = null;
    privateMode = !privateMode;
    // Clear the previous field before allowing keyboard suggestions again.
    resetTextBuffer();
    $("privacy").setAttribute("aria-pressed", String(privateMode));
    editor.classList.toggle("masked", privateMode);
    editor.setAttribute("autocorrect",privateMode ? "off" : "on");
    editor.autocomplete = privateMode ? "off" : "on";
    editor.spellcheck = !privateMode;
    refocus();
  }
  $("privacy").onclick=togglePrivacy;
  // Do not let a tap on the remote desktop move focus out of iOS's text field.
  $("screen").addEventListener(
    "touchend",
    (e) => {
      if (autoKeyboard.state==="pending" && e.isTrusted && performance.now()-tappedAt<220 && !softwareKeyboardVisible() && document.activeElement!==editor) {
        // Başlamış iOS klavye animasyonunu blur ile iptal etme; sadece eksik odağı tamamla.
        editor.focus({preventScroll:true});
      }
      if ((keyboardOpen()||autoKeyboard.state==="pending") && e.cancelable) e.preventDefault();
    },
    { passive: false },
  );
  $("remote").addEventListener("mousedown", (e) => {
    if (keyboardOpen() && e.target !== editor && (e.target as HTMLElement|null)?.tagName !== "SELECT")
      e.preventDefault();
  });
  editor.addEventListener("blur", () => {
    clearTimeout(blurTimer);
    blurTimer = setTimeout(() => {
      if (keyboardOpen() && !document.hidden && !typingPaused && !hasEditorContent() &&
          document.activeElement !== editor && !pointers.size) {
        traceKeyboard("blur_closed");toggleTyping(false);
      }
    }, 160);
  });
  editor.addEventListener("focus", () => {
    clearTimeout(blurTimer);
    restoreViewport();
  });
  function fieldChanged() {
    if (!keyboardOpen()) { fieldRevision++; return; }
    resetTextBuffer();
    refocus();
  }
  function restoreUnsentText(message="Düzenleme gönderilemedi. Bağlantıyı kontrol et.") {
    editor.value = shadowText || SENTINEL;
    const offset = shadowText ? shadow.slice(0, cursor).join("").length : SENTINEL.length;
    editor.setSelectionRange?.(offset, offset);
    feedback(message);
    return false;
  }
  function stripMarkers(raw:string, value:string) {
    if (raw === value) return;
    // Keep the native word and its selection intact on the first iPhone
    // keystroke. Assigning .value can reset the keyboard prediction context.
    if (raw === SENTINEL + value) {
      editor.setRangeText("",0,SENTINEL.length,"preserve");
      return;
    }
    const offset = raw.slice(0, editor.selectionStart ?? raw.length).split(SENTINEL_CHAR).join("").length;
    editor.value = value;
    editor.setSelectionRange(offset, offset);
  }
  function flushText(inlinePaste=false, replacement=false) {
    if (draftOnly || pendingEdit || typingPaused || document.hidden) return;
    const raw = editor.value;
    const value = raw.includes(SENTINEL_CHAR) ? raw.split(SENTINEL_CHAR).join("") : raw;
    if (value === shadowText) return;
    // Deleting the last complete grapheme needs no full diff.
    const last = shadow.at(-1);
    if (last && cursor === shadow.length && value.length + last.length === shadowText.length &&
        shadowText.startsWith(value) && raw === value) {
      if (send({kind:"key", key:"Backspace"}) === false) return restoreUnsentText();
      if (!value || privateMode) return resetTextBuffer();
      shadow.pop();
      shadowText = value;
      cursor--;
      return;
    }
    // Common iPhone append: avoid re-segmenting the entire paragraph.
    // Keep Unicode cluster changes, replacements and IME edits on the diff path.
    if (!inlinePaste && cursor === shadow.length && shadow.length < 512 &&
        value.length === shadowText.length + 1 && value.startsWith(shadowText) &&
        /^[ -~ÇĞİÖŞÜçğıöşü]$/.test(value.slice(-1)) &&
        (!shadow.length || /^[ -~ÇĞİÖŞÜçğıöşü]$/.test(shadow[shadow.length - 1]!))) {
      const text = value.slice(-1);
      if (send({kind:"text", text}) === false) return keepDraft();
      if (privateMode) return resetTextBuffer();
      shadow.push(text);
      shadowText = value;
      cursor++;
      stripMarkers(raw,value);
      return;
    }
    const next = letters(value);
    let from = 0,
      tail = 0;
    while (
      from < shadow.length &&
      from < next.length &&
      shadow[from] === next[from]
    )
      from++;
    if (from === shadow.length && from === next.length) return;
    while (
      tail < shadow.length - from &&
      tail < next.length - from &&
      shadow.at(-1 - tail) === next.at(-1 - tail)
    )
      tail++;
    // QuickType replaces a word up to the new caret. Leaving a matching
    // word ending behind requires an extra arrow event before the next space.
    // Keep only the untouched suffix beyond both carets, never other words.
    if (replacement && tail && editAckSupported && editor.selectionStart === editor.selectionEnd) {
      const after = letters(value.slice(editor.selectionEnd)).length;
      if (after === shadow.length - cursor && after < tail &&
          !/\s/u.test(next.slice(next.length-tail,next.length-after).join("")))
        tail = after;
    }
    const move = shadow.length - tail - cursor,
      erase = shadow.length - tail - from;
    const insert = next.slice(from, next.length - tail).join("");
    if (unsafeKeystroke.test(insert)) {
      // A non-cancelable iOS edit can bypass beforeinput. Do not apply even
      // the erase half of a replacement that contains an implicit Return.
      if (!erase && /^[\r\n\u2028\u2029]+$/.test(insert))
        return restoreUnsentText("Göndermek için paneldeki ↵ tuşuna dokun.");
      return keepDraft();
    }
    if (
      insert.length > 512 ||
      erase > 512 ||
      Math.abs(move) > 512 ||
      next.length > 512
    ) {
      return restoreUnsentText("Bir alanda en fazla 512 karakter");
    }
    const removed = (move === 0 || editAckSupported) && erase > 1 ? shadow.slice(from, from + erase).join("") : "";
    // Keep the full command below the DataChannel packet limit.
    const expected = removed || undefined;
    if (expected && (expected.length > 512 || JSON.stringify([insert, expected]).length > 1200)) {
      // Never silently fall back to hundreds of unverified Backspaces.
      return restoreUnsentText("Daha kısa bir metin seç.");
    }
    const message:InputCommand =
      !move && !erase
        ? { kind: "text", text: insert }
        : !move && erase === 1 && !insert
          ? { kind: "key", key: "Backspace" }
          : { kind: "edit", move, erase, text: insert, ...(expected ? { expected } : {}) };
    if (inlinePaste && pasteAckSupported && !privateMode && message.kind === "text" &&
        insert && !/[\x00-\x1f\x7f\u200b\u2028\u2029]/.test(insert)) {
      message.pasteID = waitForEdit(false, "paste");
    }
    if (expected && editAckSupported) {
      if (move) {
        // AX ranges use UTF-16; arrow keys count graphemes. Select in-place
        // without racing asynchronous arrow events against an AX read.
        const end = shadow.length - tail;
        const units = shadow.slice(Math.min(cursor,end),Math.max(cursor,end)).join("").length;
        if (units > 512) {
          return restoreUnsentText("Daha kısa bir metin seç.");
        }
        message.endOffset = Math.sign(move) * units;
      }
      message.editID = waitForEdit(!insert);
    }
    if (send(message) === false) {
      if (message.editID !== undefined || message.pasteID !== undefined) cancelEdit();
      return insert ? keepDraft() : restoreUnsentText();
    }
    shadow = next;
    shadowText = value;
    cursor = next.length - tail;
    if (!value || privateMode) clearEditor();
    else stripMarkers(raw,value);
  }
  function editSelection(backward:boolean) {
    if (composing || draftOnly || typingPaused || document.hidden) return;
    if (pendingEdit && (!editor.value || editor.value === SENTINEL)) return;
    if (!shadow.length && !pendingEdit) {
      send({ kind: "key", key: backward ? "Backspace" : "Delete" });
      resetTextBuffer();
      return;
    }
    let left = editor.selectionStart,
      right = editor.selectionEnd;
    if (left === right) {
      if (backward)
        left -= left === shadowText.length && editor.value === shadowText
          ? shadow.at(-1)?.length ?? 0 : letters(editor.value.slice(0, left)).at(-1)?.length ?? 0;
      else right += letters(editor.value.slice(right))[0]?.length || 0;
    }
    if (left === right) return;
    editor.setRangeText("", left, right, "end");
    flushText();
  }
  function backspace() {
    editSelection(true);
  }
  function explicitReturn(e:KeyboardEvent) {
    return e.isTrusted && e.key === "Enter" && !e.defaultPrevented && !e.repeat &&
      !e.isComposing && !composing && e.keyCode !== 229 &&
      (!e.code || e.code === "Enter" || e.code === "NumpadEnter");
  }
  // A submit is never queued. Only the keydown or the panel button's own
  // activation may dispatch it, synchronously, into a settled editor.
  function submitEditor() {
    if (draftOnly || typingPaused || composing || document.hidden || !keyboardOpen()) return;
    if (pendingEdit || pendingBoard || editor.value !== (shadowText || SENTINEL)) {
      feedback("Metin henüz hazır değil. Kontrol edip tekrar ↵ tuşuna dokun.");
      return;
    }
    if (send({kind:"key",key:"Enter"}) === true) toggleTyping(false);
  }
  function special(key:string) {
    if (key === "Enter") return;
    if (draftOnly || typingPaused || document.hidden) return;
    if (pendingEdit) {
      feedback("Düzenleme sürüyor. Tuşu tekrar dene.");
      return;
    }
    if ((key === "ArrowLeft" || key === "ArrowRight") && shadow.length) {
      const left = key === "ArrowLeft";
      const pos = left ? editor.selectionStart : editor.selectionEnd;
      const offset =
        editor.selectionStart !== editor.selectionEnd
          ? 0
          : left
            ? -(letters(editor.value.slice(0, pos)).at(-1)?.length || 0)
            : letters(editor.value.slice(pos))[0]?.length || 0;
      editor.setSelectionRange(pos + offset, pos + offset);
      syncCaret();
      return;
    }
    if (key === "Delete") {
      editSelection(false);
      return;
    }
    if (send({ kind: "key", key }) !== false) fieldChanged();
  }
  function syncCaret() {
    if (
      composing || pendingEdit || draftOnly || typingPaused || document.hidden ||
      !shadow.length ||
      editor.selectionStart !== editor.selectionEnd ||
      editor.value !== shadowText ||
      document.activeElement !== editor
    )
      return;
    const at = editor.selectionStart === shadowText.length
      ? shadow.length : letters(shadowText.slice(0, editor.selectionStart)).length;
    if (
      at !== cursor &&
      send({ kind: "edit", move: at - cursor, erase: 0, text: "" }) !== false
    )
      cursor = at;
  }
  document.addEventListener("selectionchange", syncCaret);
  editor.addEventListener("selectionchange", syncCaret);
  editor.addEventListener("compositionstart", () => {
    if (autoKeyboard.state==="pending") confirmAutoKeyboard(true);
    composing = true;
  });
  editor.addEventListener("compositionend", () => {
    composing = false;
    flushText();
  });
  editor.addEventListener("beforeinput", (e) => {
    if (composing || e.isComposing || !e.cancelable) return;
    if (draftOnly) return;
    if (pendingEdit && e.inputType?.startsWith("delete")) {
      if (editor.value === SENTINEL) e.preventDefault();
      return;
    }
    if (
      e.inputType === "insertLineBreak" ||
      e.inputType === "insertParagraph"
    ) {
      e.preventDefault();
      // Dictation and replacements can emit these without a Return key.
      if (keyboardOpen()) feedback("Göndermek için paneldeki ↵ tuşuna dokun.");
    } else if (e.inputType?.startsWith("delete") && !shadow.length) {
      e.preventDefault();
      editSelection(!e.inputType.endsWith("Forward"));
    }
  });
  editor.addEventListener("input", (e) => {
    if (selectionRecovery || pasteRecovery) clearSelectionRecovery();
    if (autoKeyboard.state==="pending") confirmAutoKeyboard(true);
    if (composing || e.isComposing || draftOnly) return;
    if (pendingEdit) {
      pendingEdit.replacement = e.inputType === "insertReplacementText";
      return;
    }
    if (
      !shadow.length && editor.value !== SENTINEL &&
      (e.inputType?.startsWith("delete") ||
        (!e.inputType &&
          editor.value.length < SENTINEL.length &&
          !editor.value.split(SENTINEL_CHAR).join("")))
    ) {
      editSelection(!e.inputType?.endsWith("Forward"));
      return;
    }
    flushText(false,e.inputType === "insertReplacementText");
  });
  editor.addEventListener("keydown", (e) => {
    physicalKeys.add(e.code||e.key);
    if (composing || e.isComposing) return;
    if (e.key === "Enter") {
      const submit = explicitReturn(e) && document.activeElement === editor &&
        !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey;
      e.preventDefault();
      if (submit) submitEditor();
      return;
    }
    if (
      ["Tab", "Escape", "ArrowUp", "ArrowDown"].includes(e.key) ||
      (!shadow.length && ["ArrowRight", "ArrowLeft", "Delete"].includes(e.key))
    ) {
      e.preventDefault();
      special(e.key);
    }
  });
  editor.addEventListener("keyup",e=>physicalKeys.delete(e.code||e.key));
  editor.addEventListener("blur",()=>physicalKeys.clear());
  resetTextBuffer();
  document.querySelectorAll<HTMLButtonElement>("[data-key]").forEach((b) => {
    if (b.dataset.key === "Enter") {
      b.onclick = e => {
        if (e.isTrusted && !e.defaultPrevented && e.detail <= 1) submitEditor();
        refocus();
      };
      return;
    }
    if (b.dataset.key !== "Backspace") {
      b.onclick = () => {
        if (b.dataset.key) special(b.dataset.key);
        refocus();
      };
      return;
    }
    let delay:Timer|null = null,
      repeat:Timer|null = null,
      held = false;
    function stop() {
      if (delay !== null) clearTimeout(delay);
      if (repeat !== null) clearInterval(repeat);
      delay = repeat = null;
      held = false;
      virtualDeleteHeld=false;
    }
    b.addEventListener("pointerdown", (e) => {
      if (!e.isPrimary || held) return;
      e.preventDefault();
      held = true;
      virtualDeleteHeld=true;
      b.setPointerCapture?.(e.pointerId);
      backspace();
      delay = setTimeout(() => {
        if (held) {
          backspace();
          repeat = setInterval(backspace, 75);
        }
      }, 350);
    });
    for (const name of ["pointerup", "pointercancel", "lostpointercapture"])
      b.addEventListener(name, stop);
    b.addEventListener("contextmenu", (e) => e.preventDefault());
    // Pointer activation already fired on down; keyboard/AT click has detail=0.
    b.addEventListener("click", (e) => {
      if (e.detail === 0 && !held) backspace();
    });
    globalThis.addEventListener?.("blur", stop);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) stop();
    });
  });

  if (globalThis.visualViewport) syncVisualViewport();
  let boardPasteSupported = false, nextBoardID = 0;
  let pendingBoard: {id:number; finish:(verified:boolean, revision?:number)=>void}|null = null;
  function orderedPaste(text:string, signal:AbortSignal) {
    // Only older peers use HTTP. A missing receipt must never cause a replay.
    if (!boardPasteSupported) return undefined;
    return new Promise<{verified:boolean; revision:number|undefined}>(resolve => {
      if (signal.aborted || pendingBoard || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) {
        resolve({verified:false, revision:undefined});
        return;
      }
      nextBoardID = nextBoardID % 2147483647 + 1;
      const id = nextBoardID;
      if (pendingEdit?.source === "clipboard") pendingEdit.boardID = id;
      const cancel = () => finish(false);
      const lookup = setTimeout(() => {
        if (pendingBoard?.id === id && !typingPaused) live?.checkReceipt?.("board",id);
      },2200);
      const timer = setTimeout(cancel, 5500);
      function finish(verified:boolean, revision?:number) {
        if (pendingBoard?.id !== id) return;
        pendingBoard = null;
        clearTimeout(timer);
        clearTimeout(lookup);
        signal.removeEventListener("abort", cancel);
        resolve({verified,revision});
      }
      pendingBoard = {id,finish};
      signal.addEventListener("abort", cancel, {once:true});
      if (!send({kind:"boardPaste", boardID:id, text})) cancel();
    });
  }
  function pasteTarget(inline:boolean) {
    const revision = fieldRevision;
    const start = editor.selectionStart, end = editor.selectionEnd;
    const original = editor.value;
    return (text:string) => {
      if (revision !== fieldRevision || composing || draftOnly || typingPaused || document.hidden ||
          editor.value !== original || editor.selectionStart !== start || editor.selectionEnd !== end)
        return null;
      const empty = original === SENTINEL;
      const selected = !empty && start !== end;
      const plain = !/[\x00-\x1f\x7f\u200b\u2028\u2029]/.test(text);
      // Inline paste must follow the click and any keystrokes on the same
      // ordered connection. An HTTP pasteboard update cannot prove insertion.
      if ((inline || selected) && plain && text.length <= 512 &&
          (empty || original.length - (end-start) + text.length <= 512)) {
        if (autoKeyboard.state==="pending") confirmAutoKeyboard(true);
        if (!keyboardOpen()) return null;
        if (!empty) editor.setRangeText(text, start, end, "end");
        else {
          editor.value = text;
          editor.setSelectionRange(text.length, text.length);
        }
        // If a deletion is awaiting confirmation, merge into the same draft.
        // Never skip ahead of it.
        if (pendingEdit) {
          pendingEdit.queuedPaste = true;
        } else if (flushText(true) !== false) syncCaret();
        return "typed" as const;
      }
      if (selected || pendingEdit) return null;
      if (!keyboardOpen() || privateMode) return (_ok:boolean) => false;
      syncCaret();
      if (shadowText && letters(shadowText.slice(0, start)).length !== cursor) return null;
      const id = waitForEdit(false, "clipboard");
      // Keep line breaks in the local draft. Never synthesize Return for a
      // paste, as that could submit a message or execute a terminal command.
      text = text.replace(/\r\n?/g, "\n");
      const offset = shadowText ? start : 0;
      const pasted = shadowText.slice(0,offset) + text + shadowText.slice(offset);
      const tracked = pasted.length <= 512 && !pasted.includes(SENTINEL_CHAR);
      if (tracked) {
        shadowText = pasted;
        shadow = letters(shadowText);
        cursor = letters(shadowText.slice(0,offset + text.length)).length;
        editor.value = shadowText;
        editor.setSelectionRange(offset + text.length, offset + text.length);
      } else clearEditor();
      return (ok:boolean) => {
        if (pendingEdit?.id !== id) return false;
        if (!ok) traceKeyboard("board_unconfirmed");
        if (!ok && !tracked) {
          // Large pastes cannot join the bounded edit buffer. If insertion is
          // uncertain, recover the text and any typing while the request ran.
          const newer = editor.value.split(SENTINEL_CHAR).join("");
          if (!newer) pendingEdit.largeDraft = pasted;
          const at = offset + text.length;
          editor.value = pasted.slice(0,at) + newer + pasted.slice(at);
          editor.setSelectionRange(at + newer.length, at + newer.length);
        }
        finishEdit(id, ok);
        return draftOnly;
      };
    };
  }
  function typeText(text:string) {
    return send({ kind: "text", text }) === true;
  }
  return {
    open,
    prefs,
    forgetView,
    reset,
    pixelZoom,
    preference,
    shortcut,
    typeText,
    pasteTarget,
    orderedPaste,
  };
}
