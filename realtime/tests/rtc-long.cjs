// Real loopback RTC decode + bounded getStats and reconnect churn.
// CDP renderer heap/DOM and owned browser processes are host-side proxies.
const { chromium }=require("playwright");
const assert=require("node:assert/strict");
const fs=require("node:fs"),cp=require("node:child_process");
const password=fs.readFileSync(0,"utf8").trim();
const duration=Number(process.env.RS_LONG_SECONDS||120);
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const errors=[];page.on("pageerror",error=>errors.push(error.message));
  await page.addInitScript(()=>{
    localStorage.setItem("rs-audio-speaker","off");localStorage.setItem("rs-audio-mic","off");
    window.labStatsDelay=2300;window.labMaxPerPeer=0;window.labPings=0;window.labOpenPeers=new Set();
    window.labPresented=0;
    const frameCallback=HTMLVideoElement.prototype.requestVideoFrameCallback;
    if(frameCallback)HTMLVideoElement.prototype.requestVideoFrameCallback=function(cb){
      return frameCallback.call(this,(t,meta)=>{if(this.id==="player")labPresented++;cb(t,meta);});
    };
    window.labActiveSockets=new Set();
    const PC=window.RTCPeerConnection;
    window.RTCPeerConnection=class extends PC{
      constructor(...args){super(...args);this.labPending=0;labOpenPeers.add(this);}
      async getStats(...args){
        this.labPending++;labMaxPerPeer=Math.max(labMaxPerPeer,this.labPending);
        try{
          const answer=await super.getStats(...args);
          const delay=labStatsDelay;
          if(delay)await new Promise(r=>setTimeout(r,delay));
          return answer;
        }finally{this.labPending--;}
      }
      close(){labOpenPeers.delete(this);return super.close();}
    };
    const WS=window.WebSocket;
    window.WebSocket=class extends WS{
      constructor(url,...args){
        super(url,...args);this.labKind=String(url).split("/").at(-1);labActiveSockets.add(this);
        this.addEventListener("close",()=>labActiveSockets.delete(this));
      }
      send(data){
        if(this.labKind==="control"&&typeof data==="string")try{if(JSON.parse(data).ping!=null)labPings++;}catch{}
        return super.send(data);
      }
    };
  });
  const origin=`http://127.0.0.1:${process.env.RS_TEST_PORT||8896}`;
  await page.goto(origin);
  await page.fill("#password",password);
  await page.locator("form").evaluate(el=>el.requestSubmit());
  const ready=async()=>{
    try{return await page.waitForFunction(()=>document.querySelector("#frameWait").hidden&&
      document.querySelector("#status").textContent.startsWith("RTC")&&
      labOpenPeers.size===1&&[...labActiveSockets].filter(s=>s.readyState===1).length===1,{},{timeout:25000});}
    catch(error){
      console.error("RTC_DIAGNOSTIC",errors,await page.evaluate(()=>({
        status:document.querySelector("#status")?.textContent,
        ready:document.querySelector("#frameWait")?.hidden,
        peers:[...labOpenPeers].map(p=>p.connectionState),sockets:[...labActiveSockets].map(s=>[s.labKind,s.readyState]),
        frames:labPresented,pings:labPings,maxPending:labMaxPerPeer
      })));
      throw error;
    }
  };
  await ready();
  await page.waitForTimeout(10000);
  const slow=await page.evaluate(()=>({max:labMaxPerPeer,pings:labPings}));
  if(process.env.RS_EXPECT_BASELINE)assert(slow.max>1,"baseline should reproduce overlapping getStats");
  else assert.equal(slow.max,1,"getStats must be single flight per peer");
  assert(slow.pings>=7,"control pings continue during slow getStats");
  await page.evaluate(()=>labStatsDelay=0);
  const pageCDP=await page.context().newCDPSession(page), browserCDP=await browser.newBrowserCDPSession();
  await pageCDP.send("Performance.enable");
  const metric=async(gc=false)=>{
    if(gc)await pageCDP.send("HeapProfiler.collectGarbage");
    const {metrics}=await pageCDP.send("Performance.getMetrics");
    const m=Object.fromEntries(metrics.map(x=>[x.name,x.value]));
    const dom=await pageCDP.send("Memory.getDOMCounters");
    const {processInfo}=await browserCDP.send("SystemInfo.getProcessInfo");
    const pids=processInfo.map(p=>p.id);
    let rss=0;
    try{rss=cp.execFileSync("ps",["-p",pids.join(","),"-o","rss="],{encoding:"utf8"}).trim().split(/\s+/).reduce((sum,v)=>sum+Number(v||0),0)/1024;}catch{}
    await page.locator("#stats").evaluate(el=>el.click());
    const status=await page.evaluate(()=>{
      const metric=name=>[...document.querySelectorAll("#numbers>div")].find(d=>d.querySelector("span")?.textContent.includes(name))?.querySelector("b")?.textContent;
      return {status:document.querySelector("#status").textContent,peers:labOpenPeers.size,
        sockets:[...labActiveSockets].filter(s=>s.readyState===1).length,presented:labPresented,
        decoderInfo:metric("Telefon çözücü"),encoderInfo:metric("Mac kodlayıcı")};
    });
    await page.locator("#dismiss").evaluate(el=>el.click());
    return {t:Date.now(),heap_mib:m.JSHeapUsedSize/1048576,nodes:dom.nodes,listeners:dom.jsEventListeners,
      renderer_task_seconds:m.TaskDuration,script_seconds:m.ScriptDuration,host_rss_mib:rss,
      host_cpu:Object.fromEntries(processInfo.map(p=>[p.id,p.cpuTime])),...status};
  };
  const initial=await metric(true);
  for(let i=0;i<8;i++){
    await page.evaluate(()=>[...labActiveSockets].find(s=>s.labKind==="control"&&s.readyState===1)?.close());
    await ready();
  }
  await page.waitForTimeout(1500);
  const afterReconnect=await metric(true);
  const samples=[afterReconnect];
  const finish=Date.now()+duration*1000;
  while(Date.now()<finish){
    await page.waitForTimeout(Math.min(20000,finish-Date.now()));
    const sample=await metric(false);
    assert.equal(sample.peers,1);assert.equal(sample.sockets,1);
    samples.push(sample);
  }
  const last=await metric(true);
  assert.deepEqual(errors,[]);
  assert.equal(await page.locator("#password").count(),0);
  assert(last.heap_mib-initial.heap_mib<10,"retained JS heap grew over bounded tolerance");
  assert(last.listeners-initial.listeners<50,"DOM listener count grew over bounded tolerance");
  const elapsed=(last.t-afterReconnect.t)/1000;
  const hostCpu=Object.entries(last.host_cpu).reduce((sum,[pid,t])=>sum+Math.max(0,t-(afterReconnect.host_cpu[pid]??t)),0);
  const summary={seconds:elapsed,slowGetStatsMax:slow.max,controlPings:slow.pings,reconnects:8,
    initialHeapMiB:initial.heap_mib,afterReconnectHeapMiB:afterReconnect.heap_mib,finalHeapMiB:last.heap_mib,
    initialListeners:initial.listeners,finalListeners:last.listeners,initialNodes:initial.nodes,finalNodes:last.nodes,
    hostCpuPctOneCore:100*hostCpu/elapsed,rendererTaskPctOneCore:100*(last.renderer_task_seconds-afterReconnect.renderer_task_seconds)/elapsed,
    hostRssMinMiB:Math.min(...samples.map(s=>s.host_rss_mib)),hostRssMaxMiB:Math.max(...samples.map(s=>s.host_rss_mib)),
    activePeers:last.peers,activeSockets:last.sockets,
    meanPresentedFps:(last.presented-afterReconnect.presented)/elapsed,
    decoderInfo:last.decoderInfo,encoderInfo:last.encoderInfo};
  console.log("LONG_RUN "+JSON.stringify(summary));
  if(process.env.RS_LONG_REPORT)fs.writeFileSync(process.env.RS_LONG_REPORT,JSON.stringify({summary,initial,afterReconnect,samples,last},null,2));
  await page.locator("#logout").evaluate(el=>el.click());
 }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
