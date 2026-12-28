// Same-host clock only. Browser input -> Rust -> Swift -> private AppKit text view.
const {chromium,webkit}=require("playwright");
const engine=process.env.ENGINE==="webkit"?webkit:chromium;
const fs=require("node:fs");
const assert=require("node:assert/strict");
const password=fs.readFileSync(0,"utf8").trim();
const sample="eEe deneme@example.com iİıI çÇğĞöÖşŞüÜ";
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function test(browser,route) {
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  try {
    await page.addInitScript(wanted=>{
      localStorage.setItem("rs-stream-codec","h264");
      window.peers=[];
      window.controls=0;
      window.fallbacks=0;
      window.WebSocket=class extends WebSocket {
        constructor(...args) {
          super(...args);
          if(this.url.endsWith("/control"))window.controls++;
        }
      };
      window.RTCPeerConnection=class extends RTCPeerConnection {
        async setLocalDescription(...args){
          if(wanted==="stall")return new Promise(()=>{});
          return super.setLocalDescription(...args);
        }
        constructor(...args) {
          super(...args);
          window.peers.push(this);
          this.types=[];
          this.addEventListener("icecandidate",e=>this.types.push(e.candidate?.type||"end"));
        }
      };
      window.sent=[];
      window.starts=[];
      window.addEventListener("input",e=>{
        if(e.target.id==="text")window.starts.push(performance.timeOrigin+performance.now());
      },true);
      // Exercise the real WebSocket fallback when RTC is unavailable.
      if(wanted==="WS")window.RTCPeerConnection=undefined;
      for(const [proto,name] of [[WebSocket.prototype,"WS"],[RTCDataChannel.prototype,"DC"]]){
        const send=proto.send;
        proto.send=function(data){
          if(typeof data==="string"){
            const v=JSON.parse(data);
            if(v.kind==="text")window.sent.push(name);
            if(v.fallback)window.fallbacks++;
          }
          return send.call(this,data);
        };
      }
    },route);
    await page.goto('http://127.0.0.1:'+process.env.RS_TEST_PORT+'/');
    await page.fill("#password",password);
    await page.locator("form").evaluate(el=>el.requestSubmit());
    try {
      await page.waitForFunction(prefix=>document.querySelector("#frameWait")?.hidden&&document.querySelector("#status").textContent.startsWith(prefix),route==="DC"?"RTC":"WS",{timeout:15000});
    } catch(err) {
      console.log(await page.evaluate(()=>window.peers.map(p=>[p.connectionState,p.iceConnectionState,p.iceGatheringState,p.types])));
      throw err;
    }
    await page.locator("#keyboard").evaluate(el=>el.click());
    await page.waitForFunction(()=>document.activeElement?.id==="text");
    await page.waitForTimeout(500);
    for(const char of sample){
      await page.keyboard.insertText(char);
      if(route==="stall"&&await page.evaluate(()=>window.starts.length===5)){
        await page.waitForFunction(()=>window.fallbacks===1,null,{timeout:16000});
        assert.equal(await page.evaluate(()=>window.controls),1);
        assert.equal(await page.evaluate(()=>document.activeElement.id),"text");
      }
      await delay(20);
    }
    const {sent,starts}=await page.evaluate(()=>({sent,starts}));
    assert.equal(starts.length,sample.length);
    assert.deepEqual(sent,Array(sample.length).fill(route==="stall"?"WS":route));
    const read=()=>fs.readFileSync(process.env.RS_TYPING_LOG,"utf8").split("\n").slice(0,-1).map(JSON.parse);
    for(let n=0;n<100&&read().length<sample.length;n++)await delay(20);
    const rows=read();
    assert.equal(rows.length,sample.length);
    rows.forEach((row,i)=>assert.equal(row.value,sample.slice(0,i+1)));
    function stats(values){
      const sorted=values.slice().sort((a,b)=>a-b);
      assert.ok(sorted.every(Number.isFinite)&&sorted[0]>=-1,"clock discontinuity");
      return [0.5,0.95,1].map(p=>sorted[Math.ceil(p*sorted.length)-1].toFixed(2)).join("/");
    }
    const first=rows[0];
    console.log(process.env.ENGINE,route,"first input to native / event creation / AppKit ms",
      [first.received-starts[0],first.event-first.received,first.applied-first.event].map(n=>n.toFixed(2)).join("/"));
    console.log("PASS",process.env.ENGINE,route,rows.length,"ordered characters, p50/p95/max ms, browser to AppKit",
      stats(rows.map((r,i)=>r.applied-starts[i])),"native",stats(rows.map(r=>r.applied-r.received)));
    await page.locator("#logout").evaluate(el=>el.click());
    await page.waitForSelector("#password");
  } finally {await page.close();}
}
(async()=>{
 const routes=process.env.RS_TYPING_ROUTE?[process.env.RS_TYPING_ROUTE]:["WS","stall","DC"];
 for(const route of routes){
 assert.ok(["WS","stall","DC"].includes(route));
 const browser=await engine.launch({executablePath:engine===chromium?process.env.CHROMIUM_PATH:process.env.WEBKIT_PATH});
 try {await test(browser,route);}
 finally {await browser.close();}
 }
})().catch(err=>{console.error(err);process.exitCode=1;});
