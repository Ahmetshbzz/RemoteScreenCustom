// Only synthetic screen content from isolated_panel.py. No real user input.
const {chromium,webkit}=require("playwright");
const assert=require("node:assert/strict");
const password=require("node:fs").readFileSync(0,"utf8").trim();
(async()=>{
  const engine=process.env.ENGINE==="webkit"?webkit:chromium;
  const browser=await engine.launch({executablePath:engine===webkit?process.env.WEBKIT_PATH:process.env.CHROMIUM_PATH});
  try {
    const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
    const page=await context.newPage();
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    let controls=0,checks=0,videoSockets=0;
    page.on("websocket",socket=>{if(socket.url().endsWith("/control"))controls++;if(socket.url().endsWith("/video"))videoSockets++;});
    page.on("request",req=>{if(req.url().endsWith("/api/status"))checks++;});
    await page.addInitScript(()=>{
      window.WebSocket=class extends WebSocket {
        constructor(url,...args){
          super(url,...args);
          if (url.endsWith("/control")) {
            window.controlSocket=this;
            this.addEventListener("close",()=>{if (window.oldControl===this) window.lostAt??=performance.now();},{capture:true});
          }
        }
      };
      const stats=RTCPeerConnection.prototype.getStats;
      window.samples=0;
      RTCPeerConnection.prototype.getStats=function(...args){
        if (++window.samples===1) return new Promise(()=>{});
        return stats.apply(this,args);
      };
      localStorage.setItem("rs-stream-codec","h264"); // The synthetic source is AVC only.
      Object.defineProperty(document,"pictureInPictureEnabled",{value:false});
      HTMLVideoElement.prototype.webkitSupportsPresentationMode=()=>false;
      window.setHidden=hidden=>{
        Object.defineProperty(document,"hidden",{value:hidden,configurable:true});
        document.dispatchEvent(new Event("visibilitychange"));
      };
    });
    const origin="http://127.0.0.1:"+process.env.RS_TEST_PORT;
    await page.goto(origin);
    await page.fill("#password",password);
    await page.locator("form").evaluate(form=>form.requestSubmit());
    const live=target=>target.waitForFunction(()=>document.querySelector("#frameWait")?.hidden &&
      document.querySelector("#resumeFrame")?.hidden && document.querySelector("#screen").naturalWidth>0,{},{timeout:40000});
    await live(page);
    await page.waitForFunction(()=>window.samples>=2,{}, {timeout:8000});
    if (process.env.RS_TEST_ONLY==="warm_resume.cjs") assert.equal(videoSockets,0);
    const before=controls;
    await page.locator("#keyboard").evaluate(el=>el.click());
    await page.keyboard.insertText("İstanbul");
    const editor=page.locator("#text");
    assert.equal(await editor.inputValue(),"İstanbul");
    for(let i=0;i<2;i++){
      await page.evaluate(()=>{
        Object.defineProperty(player,"readyState",{value:0,configurable:true});
        setHidden(true);
        delete player.readyState;
      });
      await page.waitForTimeout(500);
      assert.ok(await page.evaluate(()=>!resumeFrame.hidden && resumeFrame.width>0 &&
        frameWait.classList.contains("refreshing") && !frameWait.hidden));
      const start=Date.now();
      await page.evaluate(simulateIceDelay=>{
        if(simulateIceDelay) {
          const proto=RTCPeerConnection.prototype;
          const state=Object.getOwnPropertyDescriptor(proto,"connectionState");
          Object.defineProperty(proto,"connectionState",{...state,get:()=>"disconnected"});
          window.restoreIce=()=>Object.defineProperty(proto,"connectionState",state);
        }
        setHidden(false);
      },i===1);
      await live(page);
      assert.ok(await page.evaluate(()=>resumeFrame.hidden));
      assert.equal(controls,before);
      assert.equal(await editor.inputValue(),"İstanbul");
      if(i===1){
        await editor.focus();
        await page.keyboard.insertText("!");
        assert.equal(await page.locator("#draftWarning").isVisible(),false);
        assert.equal(await editor.inputValue(),"İstanbul!");
        await page.evaluate(()=>window.restoreIce());
      }
      console.log(process.env.ENGINE,"warm frame in",Date.now()-start,"ms, no new control socket");
    }
    await page.locator("#hideKeyboard").evaluate(el=>el.click());
    await page.locator("#zoom").click();
    const zoomWidth=await page.evaluate(()=>document.querySelector("#screen").getBoundingClientRect().width);
    assert.ok(zoomWidth>600);
    // A visible control failure must preserve the preview, then present
    // live video over exactly one new authenticated connection.
    const restart=process.env.RS_RESTART_MARKER;
    if(restart){
      await page.locator("#keyboard").evaluate(el=>el.click());
      await page.keyboard.insertText("devam");
      assert.equal(await editor.inputValue(),"devam");
    }
    await page.evaluate(reboot=>{
      const original=window.fetch;
      window.fetch=function(path,...args){
        if(path==="/api/status"){
          window.checkDelay=performance.now()-window.lostAt;
          window.fetch=original;
        }
        return original.call(this,path,...args);
      };
      window.oldControl=controlSocket;
      if (!reboot) {
        // A failing send can trigger recovery before WebKit posts "close".
        // Measure from the simulated loss, including that dispatch delay.
        window.lostAt=performance.now();
        oldControl.close();
      }
    },Boolean(restart));
    if (restart) {
      require("node:fs").writeFileSync(restart,"ready",{flag:"wx"});
      await page.waitForFunction(()=>window.lostAt!==undefined && !resumeFrame.hidden && !frameWait.hidden);
      assert.equal(await page.evaluate(()=>resumeFrame.getBoundingClientRect().width),zoomWidth);
    }
    await page.waitForFunction(()=>window.controlSocket!==window.oldControl);
    await live(page);
    const result=await page.evaluate(()=>({
      check:Math.round(window.checkDelay),
      live:Math.round(performance.now()-window.lostAt),
      width:document.querySelector("#screen").getBoundingClientRect().width,
    }));
    console.log(process.env.ENGINE,"visible loss → session check / live frame (ms)",result.check,result.live);
    assert.ok(Number.isFinite(result.check) && result.check>=0 && result.check<=result.live);
    assert.equal(result.width,zoomWidth);
    assert.equal(controls,before+1);
    if(restart){
      assert.equal(await editor.inputValue(),"devam");
      await editor.focus();
      await page.keyboard.insertText("!");
      assert.equal(await editor.inputValue(),"devam!");
      assert.equal(await page.locator("#draftWarning").isVisible(),false);
      await page.locator("#hideKeyboard").evaluate(el=>el.click());
    }
    // A lost control socket must not clear the only visible frame.
    await page.evaluate(()=>{setHidden(true);window.dispatchEvent(new Event("offline"));});
    await page.waitForTimeout(350);
    assert.equal(await page.evaluate(()=>resumeFrame.getBoundingClientRect().width),zoomWidth);
    assert.ok(await page.evaluate(()=>!resumeFrame.hidden && !frameWait.hidden &&
      resumeFrame.getContext("2d").getImageData(10,10,1,1).data[0]>10));
    await page.evaluate(()=>setHidden(false));
    await live(page);
    assert.ok(controls>before+1);
    assert.equal(await page.evaluate(()=>document.querySelector("#screen").getBoundingClientRect().width),zoomWidth);
    // A newly opened page with the same cookie can reclaim a suspended slot.
    await page.evaluate(()=>setHidden(true));
    await page.waitForTimeout(500);
    const next=await page.context().newPage();
    let queries=0;
    next.on("request",req=>{if(req.url().endsWith("/api/status"))queries++;});
    const response=await next.goto(origin);
    assert.equal(response.headers()["cache-control"],"no-store");
    assert.equal(await next.evaluate(()=>document.documentElement.dataset.session),"active");
    await live(next);
    const assets=await next.evaluate(()=>performance.getEntriesByType("resource")
      .filter(e=>/\/(app\.js|style\.css)\?v=[a-f0-9]{64}$/.test(e.name))
      .map(e=>e.transferSize));
    assert.equal(assets.length,2);
    console.log("Repeat JS and CSS transfer sizes",assets);
    assert.equal(queries,0);
    if (restart) assert.ok(checks>3 && checks<15);
    else assert.equal(checks,3);
    assert.deepEqual(errors,[]);
    await next.locator("#logout").evaluate(el=>el.click());
    await next.waitForSelector("#password");
    assert.equal(await next.evaluate(()=>resumeFrame.width),0);
    console.log("PASS",process.env.ENGINE,"standby handoff, authenticated first load, logout");
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
