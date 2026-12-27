// Isolated real panel: deterministic FIFO arrival delay simulates buffered
// media separately from a stable, high control RTT. No real network changed.
const { chromium, webkit } = require("playwright");
const assert=require("node:assert/strict");
const password=require("node:fs").readFileSync(0,"utf8").trim();
const engine=process.env.ENGINE==="webkit"?webkit:chromium;
(async()=>{
  const browser=await engine.launch({executablePath:engine===webkit?process.env.WEBKIT_PATH:process.env.CHROMIUM_PATH});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844}});
    const errors=[];page.on("pageerror",error=>errors.push(error.message));
    await page.addInitScript(()=>{
      window.RTCPeerConnection=undefined;
      localStorage.setItem("rs-audio-speaker","off");localStorage.setItem("rs-audio-mic","off");
      window.labDelay=0;window.labRtt=260;window.labQuality=[];window.labSockets=new Set();
      window.labDecoder=[];window.labRejected=false;
      const nativeConfigure=window.VideoDecoder.prototype.configure;
      window.VideoDecoder.prototype.configure=function(config){
        labDecoder.push(config.hardwareAcceleration??"default");
        if(config.hardwareAcceleration==="prefer-hardware"&&!labRejected){
          labRejected=true;throw new DOMException("fixture rejects hardware hint","NotSupportedError");
        }
        return nativeConfigure.call(this,config);
      };
      const NativeSocket=window.WebSocket;
      const messageSetter=Object.getOwnPropertyDescriptor(NativeSocket.prototype,"onmessage").set;
      window.WebSocket=class extends NativeSocket{
        constructor(url,...args){
          super(url,...args);
          this.labKind=String(url).split("/").at(-1);this.labAt=0;
          labSockets.add(this);
          this.addEventListener("close",()=>labSockets.delete(this));
        }
        get onmessage(){return this.labHandler;}
        set onmessage(handler){
          this.labHandler=handler;
          messageSetter.call(this,handler?event=>{
            let delay=this.labKind==="video"?labDelay:0;
            if(this.labKind==="control"&&typeof event.data==="string"){
              try{if(JSON.parse(event.data).pong!=null)delay=labRtt;}catch{}
            }
            if(this.labKind==="video"){
              const now=performance.now();
              this.labAt=Math.max(now+delay,this.labAt+1);
              delay=Math.max(0,this.labAt-now);
            }
            if(delay>0)setTimeout(()=>{
              if(this.labHandler===handler&&this.readyState===1)handler.call(this,event);
            },delay);
            else handler.call(this,event);
          }:null);
        }
        send(data){
          if(this.labKind==="control"&&typeof data==="string"){
            try{const c=JSON.parse(data);if(c.level!=null||c.budget!=null)labQuality.push(c);}catch{}
          }
          return super.send(data);
        }
      };
    });
    const origin=`http://127.0.0.1:${process.env.RS_TEST_PORT||8896}`;
    await page.goto(origin);
    await page.fill("#password",password);
    await page.locator("form").evaluate(el=>el.requestSubmit());
    try {await page.waitForFunction(()=>document.querySelector("#frameWait").hidden,{},{timeout:20000});}
    catch(error){
      console.error("INITIAL_DIAGNOSTIC",engine.name(),errors,await page.evaluate(()=>({
        decoder:window.labDecoder,status:document.querySelector("#status")?.textContent,
        login:document.querySelector("#login-error")?.textContent,
        sockets:window.labSockets&&[...labSockets].map(s=>[s.labKind,s.readyState]),
      })));throw error;
    }
    await page.waitForTimeout(6500);
    await page.locator("#stats").evaluate(el=>el.click());
    const queueMetric=()=>page.evaluate(()=>{
      const row=[...document.querySelectorAll("#numbers>div")].find(d=>d.querySelector("span")?.textContent.includes("Ek video kuyruğu"));
      return row?.querySelector("b")?.textContent;
    });
    const stable=await page.evaluate(()=>({quality:labQuality,decoder:labDecoder, status:document.querySelector("#status").textContent}));
    const stableQueue=await queueMetric();
    if(process.env.RS_EXPECT_BASELINE){
      assert(stable.quality.some(c=>c.budget<100),"baseline should reproduce downgrade at stable RTT");
      console.log("BASELINE",engine.name(),"stable 260ms RTT budget commands",JSON.stringify(stable.quality));
      await page.locator("#logout").evaluate(el=>el.click());
      return;
    }
    assert.deepEqual(stable.quality,[],"stable 260ms RTT alone must not reduce quality");
    assert.deepEqual(stable.decoder.slice(0,2),["prefer-hardware","default"]);
    await page.evaluate(()=>labDelay=450);
    await page.waitForFunction(()=>labQuality.some(c=>c.budget<100),{},{timeout:12000});
    await page.waitForTimeout(3000);
    const reduced=await page.evaluate(()=>Math.min(...labQuality.flatMap(c=>c.budget==null?[]:[c.budget])));
    assert(reduced<100);
    const congestedQueue=await queueMetric();
    await page.evaluate(()=>labDelay=0);
    try {
      await page.waitForFunction(low=>labQuality.filter(c=>c.budget!=null).at(-1)?.budget>low,reduced,{timeout:22000});
    } catch (error) {
      console.error("RECOVERY_DIAGNOSTIC",await page.evaluate(()=>({
        commands:labQuality,status:document.querySelector("#status").textContent,
        metrics:document.querySelector("#metrics")?.textContent,
        sockets:[...labSockets].map(s=>[s.labKind,s.readyState]),
      })));
      throw error;
    }
    const recovered=await page.evaluate(()=>labQuality.filter(c=>c.budget!=null).at(-1).budget);
    const recoveredQueue=await queueMetric();
    await page.click("#dismiss");
    await page.click("#zoom");
    const wasZoomed=await page.evaluate(()=>document.querySelector("#viewport").classList.contains("zoom"));
    assert(wasZoomed);
    await page.evaluate(()=>{
      [...labSockets].find(s=>s.labKind==="control"&&s.readyState===1)?.close();
    });
    await page.waitForFunction(()=>document.querySelector("#frameWait").hidden&&
      document.querySelector("#viewport").classList.contains("zoom")&&
      [...labSockets].filter(s=>s.readyState===1).length===2,{},{timeout:22000});
    assert.equal(await page.locator("#password").count(),0);
    assert.deepEqual(errors,[]);
    console.log("PASS",engine.name(),"stable 260ms RTT no downgrade; FIFO +450ms media delay budget",reduced,
      "→",recovered,"after clear; measured video queue",stableQueue,"→",congestedQueue,"→",recoveredQueue,
      "; real decoder hardware-hint fallback; zoom/session preserved");
    await page.locator("#logout").evaluate(el=>el.click());
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
