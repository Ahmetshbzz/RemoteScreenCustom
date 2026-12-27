// Isolated synthetic capture only. Compare browser workload, not battery or thermals.
const {webkit,chromium}=require("playwright");
const assert=require("node:assert/strict");
const password=require("node:fs").readFileSync(0,"utf8").trim();
(async()=>{
  const engine=process.env.ENGINE==="webkit"?webkit:chromium;
  const browser=await engine.launch({executablePath:engine===webkit?process.env.WEBKIT_PATH:process.env.CHROMIUM_PATH});
  try {
    const page=await browser.newPage({viewport:{width:844,height:390},hasTouch:true,isMobile:true});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.addInitScript(()=>{
      Object.defineProperty(navigator,"maxTouchPoints",{value:5,configurable:true});
      localStorage.setItem("rs-stream-codec","h264");
      localStorage.setItem("rs-audio-speaker","off");
      const counters=window.work={draws:0,stats:0,frames:0,controls:0,pings:0,inputPings:0,refresh:0};
      const dcSend=RTCDataChannel.prototype.send;
      RTCDataChannel.prototype.send=function(data){
        if(typeof data==="string" && JSON.parse(data).inputPing)counters.inputPings++;
        return dcSend.call(this,data);
      };
      const draw=CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage=function(...args){
        if(this.canvas.id==="resumeFrame")counters.draws++;
        return draw.apply(this,args);
      };
      const sample=RTCPeerConnection.prototype.getStats;
      RTCPeerConnection.prototype.getStats=function(...args){
        counters.stats++;
        return sample.apply(this,args);
      };
      const frame=HTMLVideoElement.prototype.requestVideoFrameCallback;
      HTMLVideoElement.prototype.requestVideoFrameCallback=function(fn){
        return frame.call(this,(...args)=>{
          if(window.dropFrame){window.dropFrame=false;return;}
          counters.frames++;
          fn(...args);
        });
      };
      const WS=WebSocket;
      window.WebSocket=class extends WS{
        constructor(url,...args){super(url,...args);if(url.endsWith("/control"))counters.controls++;}
        send(data){
          if(this.url.endsWith("/control")&&typeof data==="string"){
            const m=JSON.parse(data);
            if(m.ping!=null)counters.pings++;
            if(m.idr)counters.refresh++;
          }
          super.send(data);
        }
      };
    });
    if(process.env.RS_TEST_FIXED==="1")
      await page.addInitScript(()=>localStorage.setItem("rs-stream-quality","3"));
    await page.goto("http://127.0.0.1:"+process.env.RS_TEST_PORT+"/");
    await page.fill("#password",password);
    await page.locator("form").evaluate(el=>el.requestSubmit());
    await page.waitForFunction(()=>work.frames>0 && frameWait.hidden);
    await page.waitForTimeout(12500);
    const before=await page.evaluate(()=>work);
    await page.waitForTimeout(12000);
    const after=await page.evaluate(()=>work);
    const diff=Object.fromEntries(Object.keys(after).map(k=>[k,after[k]-before[k]]));
    console.log(process.env.ENGINE,"12s idle",JSON.stringify(diff));
    if(process.env.RS_TEST_FIXED==="1")assert.equal(await page.locator("#quality").inputValue(),"3");
    if(process.env.RS_EXPECT_BASELINE)return;
    assert.ok(diff.inputPings>=3 && diff.inputPings<=6,"idle input probes should follow stats cadence");
    assert.ok(diff.draws<=4 && diff.stats<=6 && diff.pings>=10 && diff.frames>=21 && diff.frames<=27);
    assert.equal(await page.locator("#idleFps").inputValue(),"auto");
    assert.equal(after.controls,1);
    await page.click("#stats");
    await page.waitForTimeout(3300);
    assert.ok(await page.evaluate(()=>work.stats)-after.stats>=3);
    await page.selectOption("#idleFps","4");
    await page.waitForFunction(()=>document.querySelector("#numbers").textContent.includes("Durgun · 4 FPS hedefi"));
    const at=await page.evaluate(()=>work.frames);
    await page.waitForTimeout(3000);
    assert.ok(await page.evaluate(()=>work.frames)-at>=9);
    await page.click("#dismiss");
    const mark=await page.evaluate(()=>{window.dropFrame=true;return {...work};});
    await page.waitForFunction(m=>work.frames>m.frames && work.refresh>m.refresh && frameWait.hidden,mark,{timeout:4200});
    assert.equal(await page.evaluate(()=>work.controls),1);
    assert.deepEqual(errors,[]);
    console.log("PASS lost presentation callback restored without reopening control");
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
