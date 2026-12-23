"use strict";
const $=id=>document.getElementById(id);
let running=false,currentURL=null,mode="tap",last={x:.5,y:.5},composing=false,queue=Promise.resolve();
async function post(path,data){
 const res=await fetch("/api/"+path,{method:"POST",headers:{"Content-Type":"application/json","X-Remote-Intent":"1"},body:JSON.stringify(data),credentials:"same-origin",cache:"no-store"});
 if(!res.ok)throw Error((await res.json().catch(()=>({}))).error||"Bağlantı hatası");
 return res.json()
}
function feedback(msg){$("feedback").textContent=msg}
// Consecutive deletes are interchangeable: allow a small burst of requests
// to overlap network latency while preserving a barrier before later text.
let pendingBackspaces=null,inputInFlight=0;
async function deliver(data){
 inputInFlight++;
 try{await post("input",data);feedback("Gönderildi")}catch(e){feedback(e.message)}finally{inputInFlight--}
}
function send(data){
 if(data.kind==="key"&&data.key==="Backspace"){
  if(pendingBackspaces){pendingBackspaces.count++;return}
  const batch={count:1};pendingBackspaces=batch;
  queue=queue.catch(()=>{}).then(async()=>{
   while(batch.count>0){
    const n=Math.min(3,batch.count);batch.count-=n;
    await Promise.all(Array.from({length:n},()=>deliver(data)));
   }
   if(pendingBackspaces===batch)pendingBackspaces=null;
  });
 }else{
  pendingBackspaces=null;
  queue=queue.catch(()=>{}).then(()=>deliver(data));
 }
}
function showRemote(){ document.body.classList.add("connected");$("login").hidden=true;$("remote").hidden=false;$("logout").hidden=false;if(!running){running=true;loop(++frameGeneration)}}
function showLogin(){document.body.classList.remove("connected","immersive","typing-open");running=false;frameGeneration++;frameFetch?.abort();$("remote").hidden=true;$("login").hidden=false;$("logout").hidden=true;$("typing").hidden=true;$("keyboard").classList.remove("active");$("text").blur();$("status").textContent="Yerel prototip";if(currentURL){URL.revokeObjectURL(currentURL);currentURL=null}$("screen").removeAttribute("src")}
$("login").addEventListener("submit",async e=>{e.preventDefault();$("login-error").textContent="";try{await post("login",{password:$("password").value});$("password").value="";await negotiateFrames();showRemote()}catch(e){$("login-error").textContent=e.message}});
$("logout").onclick=async()=>{try{await post("logout",{});showLogin()}catch(e){feedback(e.message)}};
// Keep exactly one frame in flight. Previous code waited an additional 125ms
// *after* capture, network and decode, unnecessarily compounding latency.
let FRAME_INTERVAL=94;const INPUT_FRAME_INTERVAL=180;
let frameGeneration=0,frameFetch=null;
function configureFrames(status){
 const rate=Number(status?.maxFrameRate);
 FRAME_INTERVAL=rate>=24?1000/23:94;
}
async function negotiateFrames(){
 try{const r=await fetch("/api/status",{cache:"no-store",credentials:"same-origin"}); if(r.ok)configureFrames(await r.json())}catch(_){}
}
function frameDelay(elapsed,busy){return Math.max(0,(busy?INPUT_FRAME_INTERVAL:FRAME_INTERVAL)-elapsed)}
document.addEventListener("visibilitychange",()=>{if(document.hidden)frameFetch?.abort()});
async function loop(generation){
 while(running&&generation===frameGeneration){
  if(document.hidden){await new Promise(resolve=>setTimeout(resolve,300));continue}
  const began=performance.now(),controller=new AbortController();
  frameFetch=controller;
  let delay=null,url=null;
  const timeout=setTimeout(()=>controller.abort(),8000);
  try{
   const res=await fetch("/api/frame",{cache:"no-store",credentials:"same-origin",signal:controller.signal});
   if(res.status===401){showLogin();break}
   if(res.status===429){delay=350;continue}
   if(!res.ok){const data=await res.json();throw Error(data.error||"Ekran alınamadı")}
   const blob=await res.blob();url=URL.createObjectURL(blob);
   const probe=new Image();probe.src=url;
   await probe.decode();
   if(!running||generation!==frameGeneration||document.hidden)continue;
   $("screen").src=url;if(currentURL)URL.revokeObjectURL(currentURL);currentURL=url;url=null;
   $("status").textContent=blob.type==="image/svg+xml"?"DEMO":"Bağlı";
  }catch(e){
   if(e.name!=="AbortError")$("status").textContent=e.message;
   delay=document.hidden?300:500;
  }finally{
   clearTimeout(timeout);
   if(frameFetch===controller)frameFetch=null;
   if(url)URL.revokeObjectURL(url);
   if(running&&generation===frameGeneration)
    await new Promise(resolve=>setTimeout(resolve,delay??frameDelay(performance.now()-began,inputInFlight>0)));
  }
 }
}
function imageGeometry(){
 const img=$("screen"),r=img.getBoundingClientRect(),ratio=img.naturalWidth/img.naturalHeight;
 if(!ratio||!r.width||!r.height)return null;
 let w=r.width,h=r.height;
 if(w/h>ratio)w=h*ratio;else h=w/ratio;
 return {left:r.left+(r.width-w)/2,top:r.top+(r.height-h)/2,width:w,height:h}
}
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
function norm(e,clamped=false){
 const r=imageGeometry();
 if(!r)return null;
 let x=(e.clientX-r.left)/r.width,y=(e.clientY-r.top)/r.height;
 if(clamped)return {x:clamp(x,0,1),y:clamp(y,0,1)};
 return x>=0&&x<=1&&y>=0&&y<=1?{x,y}:null
}
let zoomScale=1,pinch=null,blockSingle=false;
const pointers=new Map();
function pair(){
 const [a,b]=[...pointers.values()];
 return a&&b?{distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y)),mid:{clientX:(a.x+b.x)/2,clientY:(a.y+b.y)/2}}:null
}
function applyZoom(scale,focus=null,anchor=null){
 const viewport=$("viewport"),img=$("screen"),rect=viewport.getBoundingClientRect();
 const ratio=img.naturalWidth/img.naturalHeight;
 if(!ratio||!rect.width||!rect.height)return;
 focus=focus||{clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2};
 anchor=anchor||norm(focus,true);
 if(!anchor)return;
 zoomScale=clamp(scale,1,5);
 if(zoomScale<1.015)zoomScale=1;
 const zoom=zoomScale>1;
 viewport.classList.toggle("zoom",zoom);
 $("zoom").classList.toggle("active",zoom);
 $("zoom").textContent=zoom?zoomScale.toFixed(1)+"×":"2×";
 $("hint").textContent=zoom?"İki parmak: zoom · Tek parmak: ekran":"Dokun: tıkla · Kaydır: scroll · İki parmak: zoom";
 if(zoom){
  const baseWidth=Math.min(viewport.clientWidth||rect.width,(viewport.clientHeight||rect.height)*ratio);
  img.style.width=(baseWidth*zoomScale)+"px";
  img.style.height=(baseWidth*zoomScale/ratio)+"px";
  const g=imageGeometry();
  if(g){
   viewport.scrollLeft+=g.left+anchor.x*g.width-focus.clientX;
   viewport.scrollTop+=g.top+anchor.y*g.height-focus.clientY;
  }
 }else{
  img.style.width="";img.style.height="";
  viewport.scrollLeft=0;viewport.scrollTop=0;
 }
}
function beginPinch(){
 const p=pair();
 if(!p)return;
 gesture=null;blockSingle=true;
 pinch={distance:p.distance,scale:zoomScale,anchor:norm(p.mid,true)};
}
function updatePinch(){
 const p=pair();
 if(!p||!pinch||!pinch.anchor)return;
 applyZoom(pinch.scale*p.distance/pinch.distance,p.mid,pinch.anchor);
}
// A short tap clicks; a vertical touch swipe scrolls the Mac under the
// initial finger location. CSS-pixel deltas keep sensitivity independent of
// the remote display resolution and image scaling.
const SWIPE_THRESHOLD=10, SCROLL_PIXELS_PER_LINE=12, SCROLL_INTERVAL=100;
let gesture=null;
function scrollGesture(e,finish=false){
 const g=gesture;
 if(!g||g.id!==e.pointerId||g.mode!=="tap"||g.type==="mouse"||g.zoom)return false;
 const dx=e.clientX-g.x,dy=e.clientY-g.y;
 if(!g.scrolling){
  if(Math.abs(dy)<SWIPE_THRESHOLD||Math.abs(dy)<Math.abs(dx))return false;
  g.scrolling=true;g.sentY=g.y;
 }
 const now=performance.now();
 if(finish||now-g.sentAt>=SCROLL_INTERVAL){
  const delta=e.clientY-g.sentY;
  const lines=finish?Math.round(delta/SCROLL_PIXELS_PER_LINE):Math.trunc(delta/SCROLL_PIXELS_PER_LINE);
  const bounded=Math.max(-100,Math.min(100,lines));
  if(bounded){send({kind:"scroll",...g.point,dy:bounded});g.sentY+=bounded*SCROLL_PIXELS_PER_LINE;g.sentAt=now}
 }
 return true
}
$("screen").addEventListener("pointerdown",e=>{
 if(e.pointerType==="mouse"&&!e.isPrimary)return;
 pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
 $("screen").setPointerCapture(e.pointerId);e.preventDefault();
 if(pointers.size>=2){if(!pinch)beginPinch();return}
 if(blockSingle)return;
 const point=norm(e);
 if(!point)return;
 gesture={id:e.pointerId,x:e.clientX,y:e.clientY,point,mode,type:e.pointerType,zoom:zoomScale>1,scrolling:false,sentY:e.clientY,sentAt:-Infinity,panX:e.clientX,panY:e.clientY,panning:false};
});
$("screen").addEventListener("pointermove",e=>{
 if(!pointers.has(e.pointerId))return;
 pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
 if(pointers.size>=2){updatePinch();e.preventDefault();return}
 if(blockSingle||!gesture||gesture.id!==e.pointerId)return;
 const g=gesture;
 if(g.zoom&&g.mode==="tap"&&g.type!=="mouse"){
  if(g.panning||Math.hypot(e.clientX-g.x,e.clientY-g.y)>=SWIPE_THRESHOLD){
   g.panning=true;
   $("viewport").scrollLeft-=e.clientX-g.panX;
   $("viewport").scrollTop-=e.clientY-g.panY;
   g.panX=e.clientX;g.panY=e.clientY;e.preventDefault();
  }
 }else if(scrollGesture(e))e.preventDefault()
});
function cancelPointer(e){
 if(!pointers.has(e.pointerId))return;
 pointers.delete(e.pointerId);
 if(gesture?.id===e.pointerId)gesture=null;
 if(pointers.size<2)pinch=null;
 if(!pointers.size)blockSingle=false;
}
$("screen").addEventListener("pointercancel",cancelPointer);
$("screen").addEventListener("lostpointercapture",cancelPointer);
$("screen").addEventListener("pointerup",e=>{
 const g=gesture;
 const blocked=blockSingle||pointers.size>=2;
 pointers.delete(e.pointerId);
 if(pointers.size<2)pinch=null;
 if(!pointers.size)blockSingle=false;
 if(blocked){gesture=null;return}
 if(!g||g.id!==e.pointerId)return;
 if(g.panning||scrollGesture(e,true)){gesture=null;last=g.point;return}
 gesture=null;
 const end=norm(e);
 if(!end)return;
 const distance=Math.hypot(e.clientX-g.x,e.clientY-g.y);
 last=end;
 if(g.mode==="drag")send({kind:"drag",...g.point,endX:end.x,endY:end.y});
 else if(distance<SWIPE_THRESHOLD)send({kind:g.mode,...end});
});
for(const event of ["gesturestart","gesturechange","gestureend"]){
 $("screen").addEventListener(event,e=>e.preventDefault(),{passive:false});
}
globalThis.addEventListener?.("resize",()=>{if(zoomScale>1)applyZoom(zoomScale)});
function setMode(m){mode=mode===m?"tap":m;$("right").classList.toggle("active",mode==="right");$("drag").classList.toggle("active",mode==="drag")}
$("right").onclick=()=>setMode("right");$("drag").onclick=()=>setMode("drag");
$("zoom").onclick=()=>applyZoom(zoomScale>1?1:2);
function fitKeyboardFrame(){
 const body=document.body,viewport=$("viewport"),remote=$("remote"),img=$("screen");
 if(!body.classList.contains("typing-open")||!img.naturalWidth||!img.naturalHeight)return;
 const available=remote.clientHeight-document.querySelector(".controls").offsetHeight-$("typing").offsetHeight-document.querySelector(".bottom").offsetHeight;
 const ideal=viewport.clientWidth*img.naturalHeight/img.naturalWidth;
 viewport.style.setProperty("--keyboard-frame-height",Math.max(1,Math.min(available,ideal))+"px");
}
function syncVisualViewport(){
 const v=globalThis.visualViewport;
 if(v){
  document.body.style.setProperty("--app-height",Math.floor(v.height)+"px");
  document.body.style.setProperty("--app-top",Math.floor(v.offsetTop)+"px");
 }
 fitKeyboardFrame();
 if(zoomScale>1)applyZoom(zoomScale);
}
$("screen").addEventListener("load",fitKeyboardFrame);
globalThis.visualViewport?.addEventListener("resize",syncVisualViewport);
globalThis.visualViewport?.addEventListener("scroll",syncVisualViewport);
globalThis.addEventListener?.("resize",syncVisualViewport);
if(globalThis.visualViewport)syncVisualViewport();
$("keyboard").onclick=()=>{
 const box=$("typing");
 box.hidden=!box.hidden;
 document.body.classList.toggle("typing-open",!box.hidden);
 $("keyboard").classList.toggle("active",!box.hidden);
 if(!box.hidden){
  if(zoomScale>1)applyZoom(1);
  fitKeyboardFrame();
  resetTextBuffer();$("text").focus({preventScroll:true});
  // Safari recomputes visual viewport asynchronously when the keyboard opens.
  globalThis.requestAnimationFrame?.(syncVisualViewport);
 }else{
  $("text").blur();
  $("viewport").style.removeProperty("--keyboard-frame-height");
  globalThis.requestAnimationFrame?.(syncVisualViewport);
 }
};
// Keep real, invisible content under the iOS keyboard caret. An emptied
// textarea disables native Backspace repeat on some software keyboards.
// Sentinel text is never transmitted to the Mac.
const SENTINEL_CHAR="\u200b", SENTINEL=SENTINEL_CHAR.repeat(32);
function resetTextBuffer(){
 const el=$("text");
 if(el.value!==SENTINEL)el.value=SENTINEL;
 if(el.selectionStart!==SENTINEL.length||el.selectionEnd!==SENTINEL.length)
  el.setSelectionRange?.(SENTINEL.length,SENTINEL.length);
}
function flushText(){
 const el=$("text");
 let text=(el.value||"").split(SENTINEL_CHAR).join("");
 resetTextBuffer();
 while(text.length){
  let end=Math.min(text.length,256);
  if(end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1]))end--;
  send({kind:"text",text:text.slice(0,end)});text=text.slice(end)
 }
}
function backspace(){send({kind:"key",key:"Backspace"})}
const isBackwardDelete=e=>e.inputType==="deleteContentBackward"||e.inputType==="deleteWordBackward"||e.inputType==="deleteSoftLineBackward"||e.inputType==="deleteHardLineBackward";
$("text").addEventListener("focus",()=>{if(!composing)resetTextBuffer()});
$("text").addEventListener("compositionstart",()=>{composing=true});
$("text").addEventListener("compositionend",()=>{composing=false;flushText()});
$("text").addEventListener("beforeinput",e=>{
 if(composing||e.isComposing)return;
 if(isBackwardDelete(e)&&e.cancelable){
  e.preventDefault();backspace();resetTextBuffer();
 }
});
$("text").addEventListener("input",e=>{
 if(composing||e.isComposing)return;
 // Fallback for non-cancelable beforeinput and keyboards that emit input only.
 const value=$("text").value||"";
 if(isBackwardDelete(e)||(!e.inputType&&value.length<SENTINEL.length&&!value.split(SENTINEL_CHAR).join(""))){
  backspace();resetTextBuffer();return
 }
 flushText()
});
$("text").addEventListener("keydown",e=>{
 if(composing||e.isComposing)return;
 // Native Backspace goes through beforeinput/input, avoiding a duplicate
 // keydown plus input delete and retaining the keyboard's own repeat.
 if(["Enter","Tab","Escape","ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Delete"].includes(e.key)){
  e.preventDefault();send({kind:"key",key:e.key})
 }
});
resetTextBuffer();
document.querySelectorAll("[data-key]").forEach(b=>{
 if(b.dataset.key!=="Backspace"){b.onclick=()=>send({kind:"key",key:b.dataset.key});return}
 let delay=null,repeat=null,held=false;
 function stop(){if(delay!==null)clearTimeout(delay);if(repeat!==null)clearInterval(repeat);delay=repeat=null;held=false}
 b.addEventListener("pointerdown",e=>{
  if(!e.isPrimary||held)return;
  e.preventDefault();held=true;b.setPointerCapture?.(e.pointerId);backspace();
  delay=setTimeout(()=>{if(held){backspace();repeat=setInterval(backspace,75)}},350)
 });
 for(const name of ["pointerup","pointercancel","lostpointercapture"])b.addEventListener(name,stop);
 b.addEventListener("contextmenu",e=>e.preventDefault());
 // Pointer activation already fired on down; keyboard/AT click has detail=0.
 b.addEventListener("click",e=>{if(e.detail===0&&!held)backspace()});
 globalThis.addEventListener?.("blur",stop);
 document.addEventListener("visibilitychange",()=>{if(document.hidden)stop()});
});
fetch("/api/status",{cache:"no-store"}).then(async res=>{if(res.ok){configureFrames(await res.json());showRemote()}}).catch(()=>{});
