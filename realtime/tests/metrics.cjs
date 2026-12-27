// Loopback video and real DataChannel. Remove just the ICE timing field,
// then emulate a temporarily unavailable or cached WebKit stats report.
const {chromium,webkit}=require("playwright");
const assert=require("node:assert/strict");
const password=require("node:fs").readFileSync(0,"utf8").trim();
(async()=>{
  const engine=process.env.ENGINE==="webkit"?webkit:chromium;
  const browser=await engine.launch({executablePath:engine===webkit?process.env.WEBKIT_PATH:process.env.CHROMIUM_PATH});
  try {
    const page=await browser.newPage({viewport:{width:440,height:840},hasTouch:true,isMobile:true});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.addInitScript(()=>{
      localStorage.setItem("rs-stream-codec","h264");
      localStorage.setItem("rs-stream-quality","5");
      localStorage.setItem("rs-stream-idleFps","6");
      localStorage.setItem("rs-audio-speaker","off");
      window.lab={reads:0,changes:0,samples:0,mode:"missing",peers:0};
      const read=Storage.prototype.getItem;
      Storage.prototype.getItem=function(k){
        if(k.startsWith("rs-stream-"))lab.reads++;
        return read.call(this,k);
      };
      const send=RTCDataChannel.prototype.send;
      RTCDataChannel.prototype.send=function(data){
        if(lab.blockEcho && typeof data==="string" && JSON.parse(data).inputPing)return;
        return send.call(this,data);
      };
      let cached;
      window.RTCPeerConnection=class extends RTCPeerConnection {
        constructor(...args){super(...args);lab.peers++;}
        async getStats(...args){
          lab.samples++;
          if(lab.mode==="reject")throw Error("stats temporarily unavailable");
          if(lab.mode==="cached"&&cached)return cached;
          const report=new Map(await super.getStats(...args));
          for (const [k,row] of report) if(row.type==="candidate-pair")
            report.set(k,{...row,currentRoundTripTime:lab.mode==="ice"?.123:undefined});
          return cached=report;
        }
      };
    });
    await page.goto("http://127.0.0.1:"+process.env.RS_TEST_PORT+"/");
    await page.fill("#password",password);
    await page.locator("form").evaluate(el=>el.requestSubmit());
    await page.waitForFunction(()=>frameWait.hidden && lab.samples>=2);
    await page.evaluate(()=>{
      lab.reads=0;
      new MutationObserver(records=>lab.changes+=records.length).observe(document.querySelector("#metrics"),
        {childList:true,subtree:true,characterData:true,attributes:true});
    });
    await page.waitForTimeout(4200);
    const before=await page.evaluate(()=>({...lab}));
    await page.click("#stats");
    await page.waitForTimeout(1300);
    const text=()=>page.locator(".streamSummary").innerText();
    console.log(process.env.ENGINE,"hidden work",before,"summary",(await text()).replaceAll("\n"," "));
    if(process.env.RS_EXPECT_BASELINE)return;
    assert.equal(before.reads,0);
    assert.equal(before.changes,0);
    const wait=source=>page.waitForFunction(source=>{
      const row=document.querySelector(".streamSummary > div:last-child");
      return row.dataset.source===source && isFinite(parseFloat(row.querySelector("strong").textContent));
    },source,{timeout:9000});
    await wait("DC");
    const rows=await page.locator("#numbers").textContent();
    assert.match(rows,/İlk canlı kare [0-9.]+ ms/);
    assert.match(rows,/Hazırlık \/ SDP \/ görüntü [0-9.]+ \/ [0-9.]+ \/ [0-9.]+ ms/);
    await page.evaluate(()=>lab.mode="ice");
    await wait("ICE");
    assert.match(await text(),/123\.0/);
    for (const mode of ["cached","reject"]){
      await page.evaluate(mode=>lab.mode=mode,mode);
      await wait("DC");
      await page.waitForFunction(()=>document.querySelector(".streamSummary > div:nth-child(2) strong").textContent==="—");
      assert.ok(!await page.locator("#feedback").textContent().then(x=>x.includes("Ölçüm alınamadı")));
      await page.evaluate(()=>lab.mode="ice");
      await wait("ICE");
    }
    await page.evaluate(()=>{lab.mode="missing";lab.blockEcho=true;});
    await wait("WS");
    await page.evaluate(()=>lab.blockEcho=false);
    await wait("DC");
    for (const viewport of [{width:320,height:640},{width:844,height:390}]){
      await page.setViewportSize(viewport);
      await page.waitForFunction(()=>[...document.querySelectorAll(".streamSummary>div")].every(el=>el.scrollWidth<=el.clientWidth+1),null,{timeout:3000});
    }
    assert.equal(await page.evaluate(()=>lab.peers),1);
    assert.deepEqual(errors,[]);
    console.log("PASS",process.env.ENGINE,"live RTT source, missing/cached/rejected ICE reports, no reconnect");
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
