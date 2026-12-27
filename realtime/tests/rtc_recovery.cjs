// Decode real loopback RTC frames. Change only the browser statistics seen by
// the quality controller. Keep the socket, control clock and render loop live.
const {webkit,chromium}=require("playwright");
const assert=require("node:assert/strict");
const password=require("node:fs").readFileSync(0,"utf8").trim();
(async()=>{
  const fixed=process.env.RS_TEST_FIXED==="1";
  const engine=process.env.ENGINE==="webkit"?webkit:chromium;
  const browser=await engine.launch({executablePath:engine===webkit?process.env.WEBKIT_PATH:process.env.CHROMIUM_PATH});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
    await page.addInitScript(fixed=>{
      if(fixed)localStorage.setItem("rs-stream-quality","5");
      localStorage.setItem("rs-stream-codec","h264");
      localStorage.setItem("rs-stream-idleFps","4");
      localStorage.setItem("rs-audio-speaker","off");
      window.testLink={ticks:0,frozen:false,loss:true,focus:[],commands:[],controls:0};
      const native=RTCPeerConnection.prototype.getStats;
      let cached,packetsLost=0,packetsReceived=0;
      RTCPeerConnection.prototype.getStats=async function(...args){
        const report=await native.apply(this,args);
        if(testLink.frozen && cached){testLink.ticks++;return cached;}
        const snapshot=new Map(report);
        for(const [key,row] of report){
          if(row.type!=="inbound-rtp" || (row.kind??row.mediaType)!=="video")continue;
          testLink.ticks++;
          packetsReceived+=90;
          if(testLink.loss)packetsLost+=10;
          snapshot.set(key,{...row,packetsLost,packetsReceived,framesDropped:0});
          cached=snapshot;
        }
        return snapshot;
      };
      const WS=window.WebSocket;
      window.WebSocket=class extends WS {
        constructor(url,...args){super(url,...args);if(url.endsWith("/control"))testLink.controls++;}
        send(data){
          if(this.url.endsWith("/control") && typeof data==="string"){
            const msg=JSON.parse(data);
            if(msg.focus!==undefined)testLink.focus.push(msg.focus);
            if(msg.budget!==undefined||msg.level!==undefined)testLink.commands.push({...msg,tick:testLink.ticks});
          }
          return super.send(data);
        }
      };
    },fixed);
    await page.goto("http://127.0.0.1:"+process.env.RS_TEST_PORT+"/");
    await page.fill("#password",password);
    await page.locator("form").evaluate(el=>el.requestSubmit());
    if(fixed){
      await page.waitForFunction(()=>frameWait.hidden && testLink.ticks>0);
      await page.locator("#zoom").tap();
      await page.waitForFunction(()=>testLink.focus.some(Array.isArray));
      const bounds=await page.evaluate(()=>testLink.focus.at(-1));
      assert.equal(bounds.length,4);
      assert.ok(bounds[0]<bounds[2] && bounds[1]<bounds[3]);
      await page.locator("#zoom").tap();
      await page.waitForFunction(()=>testLink.focus.at(-1)===false);
    }
    await page.waitForFunction(fixed=>testLink.commands.some(c=>fixed?c.budget===45:c.level===4),fixed);
    const start=await page.evaluate(()=>{
      testLink.loss=false;
      testLink.frozen=true;
      return {...testLink};
    });
    await page.waitForFunction(t=>testLink.ticks>=t+6,start.ticks);
    assert.deepEqual(await page.evaluate(()=>testLink.commands),start.commands);
    const thaw=await page.evaluate(()=>{testLink.frozen=false;return testLink.ticks;});
    await page.waitForFunction(fixed=>testLink.commands.some(c=>fixed?c.budget===100:c.level===5),fixed,{timeout:48000});
    const result=await page.evaluate(()=>testLink);
    const recovery=result.commands.slice(start.commands.length);
    if(fixed){
      assert.deepEqual(result.commands.map(c=>c.budget),[85,70,55,45,55,65,75,85,95,100]);
      assert.ok(result.commands.every(c=>c.level===undefined));
    }else assert.deepEqual(recovery.map(c=>c.budget??("level:"+c.level)),[80,90,47,"level:5"]);
    assert.ok(recovery[0].tick>=thaw+4);
    assert.equal(result.controls,1);
    console.log("PASS",process.env.ENGINE,"cached reports held quality, recovery without reconnect",recovery);
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
