// Real isolated RTC. Chromium uses native PiP; WebKit emulates only the iOS
// presentation API, including its synchronous user activation requirement.
const {chromium,webkit}=require("playwright");
const assert=require("node:assert/strict");
const password=require("node:fs").readFileSync(0,"utf8").trim();
(async()=>{
  const engine=process.env.ENGINE==="webkit"?webkit:chromium;
  const browser=await engine.launch({executablePath:engine===webkit?process.env.WEBKIT_PATH:process.env.CHROMIUM_PATH});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
    const errors=[];
    let controls=0;
    page.on("websocket",s=>{if(s.url().endsWith("/control"))controls++;});
    page.on("pageerror",e=>errors.push(e.message));
    await page.addInitScript(mock=>{
      localStorage.setItem("rs-stream-codec","h264");
      localStorage.setItem("rs-audio-speaker","off");
      window.transitions=[];
      window.autoRequests=0;
      Object.defineProperty(navigator,"mediaSession",{configurable:true,value:{
        setActionHandler(action,fn){
          if(action!=="enterpictureinpicture")return;
          if(mock)throw new TypeError("Unavailable Safari action");
          window.browserPiP=fn;
        }
      }});
      window.setHidden=hidden=>{
        Object.defineProperty(document,"hidden",{value:hidden,configurable:true});
        document.dispatchEvent(new Event("visibilitychange"));
      };
      const send=WebSocket.prototype.send;
      WebSocket.prototype.send=function(data){
        if(typeof data==="string" && this.url.endsWith("/control")){
          const message=JSON.parse(data);
          if(typeof message.suspend==="boolean")transitions.push(message.suspend);
        }
        return send.call(this,data);
      };
      if(mock){
        Object.defineProperty(document,"pictureInPictureEnabled",{value:false});
        const proto=HTMLVideoElement.prototype;
        Object.defineProperty(proto,"webkitPresentationMode",{writable:true,value:"inline"});
        proto.webkitSupportsPresentationMode=mode=>mode==="picture-in-picture";
        proto.webkitSetPresentationMode=function(mode){
          if(mode!=="inline" && !navigator.userActivation.isActive)throw Error("missing activation");
          if(mode!=="inline" && document.hidden){
            window.autoRequests++;
            if(window.denyAuto)throw new DOMException("denied","NotAllowedError");
          }
          this.webkitPresentationMode=mode;
          this.dispatchEvent(new Event("webkitpresentationmodechanged"));
        };
      }
    },engine===webkit);
    await page.goto("http://127.0.0.1:"+process.env.RS_TEST_PORT+"/");
    await page.fill("#password",password);
    await page.locator("form").evaluate(el=>el.requestSubmit());
    await page.waitForFunction(()=>document.querySelector("#frameWait")?.hidden);
    for(const [width,height] of [[320,640],[390,844],[440,850],[844,390],[740,320]]){
      await page.setViewportSize({width,height});
      await page.waitForTimeout(150);
      assert.ok(await page.locator("#pictureQuick").isVisible());
      const fits=await page.locator("header").evaluate(h=>h.scrollWidth<=h.clientWidth+1 && h.scrollHeight<=h.clientHeight+1);
      assert.ok(fits,"header overflow "+width);
    }
    await page.setViewportSize({width:390,height:844});
    await page.waitForTimeout(180);
    const open=async()=>{
      await page.click("#stats");
      await page.locator("#pictureMode").click({timeout:5000});
      await page.waitForFunction(()=>document.pictureInPictureElement===player || player.webkitPresentationMode==="picture-in-picture",null,{timeout:4000});
    };
    await page.locator("#pictureQuick").tap();
    await page.waitForFunction(()=>document.pictureInPictureElement===player || player.webkitPresentationMode==="picture-in-picture");
    await page.evaluate(()=>setHidden(true));
    await page.waitForTimeout(550);
    await page.evaluate(()=>{
      setHidden(false);
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("pageshow"));
    });
    await page.waitForFunction(()=>!document.pictureInPictureElement && player.webkitPresentationMode!=="picture-in-picture" && frameWait.hidden);
    assert.deepEqual(await page.evaluate(()=>transitions),[],"returning from live PiP must not restart capture");
    await open();
    await page.evaluate(()=>setHidden(true));
    await page.waitForTimeout(550);
    assert.deepEqual(await page.evaluate(()=>transitions),[]);
    await page.evaluate(async()=>{
      if(document.pictureInPictureElement)await document.exitPictureInPicture();
      else player.webkitSetPresentationMode("inline");
    });
    await page.waitForFunction(()=>transitions[0]===true,null,{timeout:3000});
    await page.evaluate(()=>setHidden(false));
    await page.waitForFunction(()=>frameWait.hidden && transitions.at(-1)===false,null,{timeout:4000});
    assert.deepEqual(await page.evaluate(()=>transitions),[true,false]);
    await page.locator("#screen").tap();
    await page.evaluate(()=>{
      transitions.length=0;
      setHidden(true);
      window.browserPiP?.();
      window.browserPiP?.();
    });
    await page.waitForFunction(()=>document.pictureInPictureElement===player || player.webkitPresentationMode==="picture-in-picture",null,{timeout:2500});
    await page.waitForTimeout(500);
    assert.deepEqual(await page.evaluate(()=>transitions),[]);
    await page.evaluate(()=>setHidden(false));
    await page.waitForFunction(()=>!document.pictureInPictureElement && player.webkitPresentationMode!=="picture-in-picture" && frameWait.hidden);
    if(engine===webkit){
      assert.equal(await page.evaluate(()=>autoRequests),1);
      await page.locator("#screen").tap();
      await page.evaluate(()=>{window.denyAuto=true;setHidden(true);});
      await page.waitForFunction(()=>transitions[0]===true,null,{timeout:2000});
      assert.equal(await page.evaluate(()=>autoRequests),2);
      await page.evaluate(()=>setHidden(false));
      await page.waitForFunction(()=>frameWait.hidden && transitions.at(-1)===false);
      assert.ok(await page.locator("#pictureQuick").isVisible());
    }
    assert.equal(controls,1);
    assert.deepEqual(errors,[]);
    console.log("PASS",engine===webkit?"emulated Safari":"native Chromium","PiP, background hold, exit suspends, live return");
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
