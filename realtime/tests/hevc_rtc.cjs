// Yalnız yalıtılmış loopback sunucu ve ayrı geçici Chrome profili.
// Kişisel ekran, giriş ve mevcut tarayıcı oturumu kullanılmaz.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {spawn} = require("node:child_process");
const assert = require("node:assert/strict");
const port=Number(process.env.RS_TEST_PORT);
assert(Number.isInteger(port)&&port>1024&&port<65536);
const password=fs.readFileSync(0,"utf8").trim();
assert(/^[a-f0-9]{40}$/.test(password));
const low=process.env.RS_TEST_HEVC_LEVEL93==="1";
const detail=process.env.RS_TEST_DETAIL==="1";
const reject=process.env.RS_TEST_HEVC_REJECT==="1";
const switchCodec=process.env.RS_TEST_CODEC_SWITCH==="1";
const adjustIdle=process.env.RS_TEST_IDLE_FPS==="1";
const profile=fs.mkdtempSync(path.join(os.tmpdir(),"rs-hevc-chrome-"));
const chrome=spawn(process.env.CHROMIUM_PATH||"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",[
  "--headless","--disable-background-networking","--no-first-run","--no-default-browser-check",
  "--autoplay-policy=no-user-gesture-required","--remote-debugging-port=0","--user-data-dir="+profile,
  "about:blank",
],{stdio:"ignore"});
const delay=t=>new Promise(r=>setTimeout(r,t));
async function waitFor(fn,timeout=30000) {
  const end=Date.now()+timeout;
  do { try {const value=await fn();if(value)return value;}catch{} await delay(100); }while(Date.now()<end);
  throw Error("Isolated browser condition timed out");
}
let ws;
(async()=>{
  try {
    const debugPort=await waitFor(()=>Number(fs.readFileSync(path.join(profile,"DevToolsActivePort"),"utf8").split("\n")[0]),15000);
    const target=await waitFor(async()=> (await (await fetch("http://127.0.0.1:"+debugPort+"/json/list")).json()).find(x=>x.type==="page"),10000);
    ws=new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{ws.addEventListener("open",resolve,{once:true});ws.addEventListener("error",reject,{once:true});});
    let id=0;
    const pending=new Map();
    let fileChooser=null, uploadPaused=null;
    ws.addEventListener("message",e=>{
      const message=JSON.parse(e.data);
      if(message.method==="Page.fileChooserOpened")fileChooser=message.params;
      if(message.method==="Fetch.requestPaused")uploadPaused=message.params;
      const item=pending.get(message.id); if(!item)return;
      pending.delete(message.id); message.error?item.reject(Error(message.error.message)):item.resolve(message.result);
    });
    const call=(method,params={})=>new Promise((resolve,reject)=>{
      const next=++id; pending.set(next,{resolve,reject});ws.send(JSON.stringify({id:next,method,params}));
    });
    const evaluate=async(expression)=>{
      const result=await call("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true});
      if(result.exceptionDetails)throw Error("Browser evaluation failed");
      return result.result?.value;
    };
    await call("Page.enable");
    if(detail) await call("Emulation.setDeviceMetricsOverride",{width:440,height:850,deviceScaleFactor:3,mobile:true});
    await call("Page.addScriptToEvaluateOnNewDocument",{source:`
      if(${low&&!detail})localStorage.setItem("rs-stream-codec","hevc-low");
      window.fixturePeers=[];
      const Native=window.RTCPeerConnection;
      window.RTCPeerConnection=class extends Native {constructor(...args){super(...args);window.fixturePeers.push(this);}
        async createOffer(...args){const offer=await super.createOffer(...args);
          if(${low}){offer.sdp=offer.sdp.replace(/level-id=180(?=;|\\r|\\n)/g,"level-id=93");}
          if(${process.env.RS_TEST_HEVC_NO_FMTP==="1"}){
            const lines=offer.sdp.split("\\r\\n");
            const ids=lines.filter(l=>l.startsWith("a=rtpmap:")&&l.toUpperCase().endsWith(" H265/90000"))
              .map(l=>l.split(" ")[0].split(":")[1]);
            offer.sdp=lines.filter(l=>!ids.some(id=>l.startsWith("a=fmtp:"+id+" "))).join("\\r\\n");
          }
          return offer;}};
      localStorage.setItem("rs-audio-speaker","off");
    `});
    await call("Page.navigate",{url:"http://127.0.0.1:"+port+"/"});
    await waitFor(()=>evaluate("Boolean(document.querySelector('#password'))"),10000);
    await evaluate(`document.querySelector("#password").value=${JSON.stringify(password)};document.querySelector("form").requestSubmit();true`);
    await waitFor(()=>evaluate("Boolean(document.querySelector('#stats'))"),10000);
    await evaluate("document.querySelector('#stats').click()");
    const status=async()=>evaluate(`(async()=>{
      const player=document.querySelector("#player");
      const peer=window.fixturePeers.at(-1);
      const report=peer&&await peer.getStats();
      const inbound=report&&Array.from(report.values()).find(s=>s.type==="inbound-rtp"&&(s.kind==="video"||s.mediaType==="video"));
      return {connections:window.fixturePeers.length,status:document.querySelector("#status")?.textContent,
        label:document.querySelector("#metrics .subtitle")?.textContent,width:player?.videoWidth,height:player?.videoHeight,
        mime:inbound&&report.get(inbound.codecId)?.mimeType,decoded:inbound?.framesDecoded??0};
    })()`);
    const wanted=reject||detail?"video/h264":"video/h265";
    let last;
    let seen;
    try {
      seen=await waitFor(async()=>{
        last=await status();
        return last?.mime?.toLowerCase()===wanted&&last.decoded>0&&last.width>0&&last.status?.startsWith("RTC")&&
          last.label?.includes(reject||detail?"H.264":"H.265")&&last;
      },40000);
    } catch (e) { console.error("Last isolated state",last); throw e; }
    assert.equal(seen.connections,reject?2:1,JSON.stringify(seen));
    assert.equal(seen.width,reject?1280:low&&!detail?1200:2048);
    assert.equal(seen.height,reject?800:low&&!detail?750:1280);
    console.log("PASS actual Chrome codec and decode",JSON.stringify(seen));
    if(process.env.RS_TEST_DISPLAY_RESTORE==="1"){
      await waitFor(()=>evaluate(`document.querySelector("#numbers").textContent.includes("Mac ekranı 2048×1280")`),5000);
      assert.equal(await evaluate(`document.querySelector("#numbers").textContent.includes("H.265 sınırı 1200×750")`),detail);
      assert.equal(await evaluate(`Boolean(document.querySelector("#metrics .codecNote")?.textContent.includes("1200×750"))`),detail);
      console.log("PASS verified source pixels and profile fallback diagnostics");
    }
    if(detail) {
      const pixels=await evaluate(`(()=>{
        document.querySelector("#pixelZoom").click();
        return document.querySelector("#screen").getBoundingClientRect().width*devicePixelRatio;
      })()`);
      assert.ok(Math.abs(pixels-2048)<1, String(pixels));
      console.log("PASS Retina 1:1 physical width",pixels);
    }
    if(process.env.RS_TEST_FILE_UPLOAD==="1"){
      await evaluate("document.querySelector('#dismiss').click()");
      await call("Page.setInterceptFileChooserDialog",{enabled:true});
      await evaluate(`document.querySelector('#desktopMenu[aria-expanded="false"]')?.click()`);
      await waitFor(()=>evaluate(`document.querySelector('#fileTransfer').getBoundingClientRect().width>0`),3000);
      const button=await evaluate(`(()=>{const r=document.querySelector('#fileTransfer').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
      await call("Input.dispatchMouseEvent",{type:"mousePressed",button:"left",clickCount:1,...button});
      await call("Input.dispatchMouseEvent",{type:"mouseReleased",button:"left",clickCount:1,...button});
      await waitFor(()=>fileChooser,5000);
      assert.equal(fileChooser.mode,"selectMultiple");
      assert.equal(await evaluate(`document.querySelectorAll('input[type=file]').length`),1);
      assert.equal(await evaluate(`document.querySelector('#transferFiles').hasAttribute('accept') || document.querySelector('#transferFiles').hasAttribute('capture')`),false);
      await call("Fetch.enable",{patterns:[{urlPattern:"*/api/upload",requestStage:"Response"}]});
      const doc=await call("DOM.getDocument");
      const {nodeId}=await call("DOM.querySelector",{nodeId:doc.root.nodeId,selector:"#transferFiles"});
      assert(nodeId);
      await call("DOM.setFileInputFiles",{nodeId,files:[process.env.RS_TEST_UPLOAD_FIXTURE]});
      await waitFor(()=>uploadPaused,10000);
      assert.equal(await evaluate(`document.querySelector('.scrim')===null && document.querySelector('.transferNotice progress')!==null`),true);
      const stage=await evaluate(`(()=>{const r=document.querySelector('.stage').getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return {x,y,inside:document.elementFromPoint(x,y)?.closest('.stage')!==null};})()`);
      assert(stage.inside);
      await evaluate(`window.fixtureStageClick=false;document.querySelector('.stage').addEventListener('pointerdown',()=>window.fixtureStageClick=true,{once:true,capture:true});true`);
      await call("Input.dispatchMouseEvent",{type:"mousePressed",button:"left",clickCount:1,x:stage.x,y:stage.y});
      await call("Input.dispatchMouseEvent",{type:"mouseReleased",button:"left",clickCount:1,x:stage.x,y:stage.y});
      assert.equal(await evaluate("window.fixtureStageClick"),true);
      await call("Fetch.continueRequest",{requestId:uploadPaused.requestId});
      await call("Fetch.disable");
      await waitFor(()=>evaluate(`document.querySelector('.transferStatus')?.textContent.includes('Masaüstüne kaydedildi')`),10000);
      await call("DOM.setFileInputFiles",{nodeId,files:[process.env.RS_TEST_UPLOAD_FIXTURE]});
      await waitFor(()=>evaluate(`document.querySelector('.transferStatus')?.textContent.includes('(2).png')`),10000);
      assert.equal((await status()).connections,seen.connections);
      assert.equal(await evaluate(`(()=>{const t=document.querySelector('.transferToast.success');return !!t&&getComputedStyle(t).position==='fixed'&&getComputedStyle(t).pointerEvents==='none';})()`),true);
      await waitFor(()=>evaluate(`document.querySelector('.transferToast')===null`),7000);
      console.log("PASS native file input -> authenticated upload without reconnect; toast auto-dismisses and does not intercept desktop clicks");
    }
    if(adjustIdle){
      await evaluate("if(document.querySelector('#metrics').hidden) document.querySelector('#stats').click()");
      await evaluate(`const select=document.querySelector('#idleFps');select.value='10';select.dispatchEvent(new Event('change',{bubbles:true}));true`);
      await waitFor(()=>evaluate(`document.querySelector('#numbers').textContent.includes('Durgun · 10 FPS hedefi')`),10000);
      assert.equal(await evaluate(`localStorage.getItem('rs-stream-idleFps')`),"10");
      const same=await status();
      assert.equal(same.connections,seen.connections);
      assert.equal(same.mime.toLowerCase(),wanted);
      await evaluate(`document.querySelector('#idleFps').value='4';document.querySelector('#idleFps').dispatchEvent(new Event('change',{bubbles:true}));true`);
      await waitFor(()=>evaluate(`document.querySelector('#numbers').textContent.includes('Durgun · 4 FPS hedefi')`),10000);
      console.log("PASS 10 and 4 FPS controls acknowledged without RTC reconnect");
    }
    if(switchCodec){
      await evaluate(`if(document.querySelector('#metrics').hidden) document.querySelector('#stats').click(); const c=document.querySelector('#codec'); c.value='h264'; c.dispatchEvent(new Event('change',{bubbles:true})); true`);
      const avc=await waitFor(async()=>{let x=await status();return x?.mime?.toLowerCase()==="video/h264"&&x.decoded>0&&x.width===2048&&x.height===1280&&x.status?.startsWith("RTC")&&x;},40000);
      assert.equal(avc.connections,2);
      assert.equal(await evaluate(`localStorage.getItem('rs-stream-codec')`),"h264");
      await evaluate(`const q=document.querySelector('#quality');q.value='5';q.dispatchEvent(new Event('change',{bubbles:true}));true`);
      assert.equal(await evaluate(`localStorage.getItem('rs-stream-quality')`),"5");
      console.log("PASS manual H.264 and 2048×1280 decode",JSON.stringify(avc));
    }
  } finally {
    ws?.close();
    if(chrome.exitCode===null){chrome.kill("SIGTERM");await Promise.race([new Promise(r=>chrome.once("exit",r)),delay(1500)]);}
    // Yalnız bu testin oluşturduğu profil kaldırılır.
    fs.rmSync(profile,{recursive:true,force:true,maxRetries:3});
  }
})().catch(err=>{console.error(err.message);process.exitCode=1;});
