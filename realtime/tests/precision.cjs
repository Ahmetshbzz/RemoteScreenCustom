// Run only via isolated_panel.py with synthetic video and input.
const {chromium, webkit} = require("playwright");
const assert = require("node:assert/strict");
const password = require("node:fs").readFileSync(0,"utf8").trim();
(async()=>{
  const engine=process.env.ENGINE==="webkit"?webkit:chromium;
  const browser=await engine.launch({executablePath:engine===webkit?process.env.WEBKIT_PATH:process.env.CHROMIUM_PATH});
  try {
    for (const viewport of [{width:390,height:844},{width:844,height:390}]) {
      const page=await browser.newPage({viewport,deviceScaleFactor:3,hasTouch:true,isMobile:true});
      await page.addInitScript(()=>{
        window.taps=[];
        for (const proto of [WebSocket.prototype,window.RTCDataChannel?.prototype]) {
          if(!proto) continue;
          const original=proto.send;
          proto.send=function(data){
            if(typeof data==="string" && data.includes('"kind"')) {
              const command=JSON.parse(data);
              if (command.kind==="tap" || command.kind==="scroll") window.taps.push(command);
            }
            return original.call(this,data);
          };
        }
      });
      await page.goto('http://127.0.0.1:'+process.env.RS_TEST_PORT+'/');
      await page.fill("#password",password);
      await page.locator("form").evaluate(el=>el.requestSubmit());
      await page.waitForFunction(()=>document.querySelector("#frameWait").hidden,{},{timeout:35000});
      if (viewport.width > viewport.height) {
        const stage=await page.locator("#stage").boundingBox();
        const header=await page.locator("header").boundingBox();
        const tools=await page.locator(".controls").boundingBox();
        assert.equal(stage.height,viewport.height);
        assert.ok(header.x+header.width<=stage.x && tools.x>=stage.x+stage.width);
      }
      await page.locator("#stats").tap();
      await page.locator("#metrics summary").tap();
      assert.ok(await page.locator("#metrics details").evaluate(el=>el.open));
      await page.locator("#metrics").evaluate(el=>el.scrollTop=el.scrollHeight);
      await page.locator("#dismiss").tap();
      await page.locator("#stats").tap();
      assert.ok(await page.locator("#metrics").evaluate(el=>el.scrollTop===0 && !el.querySelector("details").open));
      if (await page.locator(".closeMetrics").isVisible()) {
        await page.touchscreen.tap(6,Math.floor(viewport.height/2));
        await page.locator("#metrics").waitFor({state:"hidden"});
        assert.equal(await page.evaluate(()=>window.taps.length),0);
      } else await page.locator("#dismiss").tap();
      await page.locator("#precision").click();
      const result=await page.evaluate(async()=>{
        const screen=document.querySelector("#screen");
        // Synthetic pointer IDs aren't registered with the browser capture API.
        screen.setPointerCapture=()=>{};
        const r=screen.getBoundingClientRect(), ratio=screen.naturalWidth/screen.naturalHeight;
        const w=Math.min(r.width,r.height*ratio),h=w/ratio;
        const left=r.left+(r.width-w)/2, top=r.top+(r.height-h)/2;
        function fire(type,x,y){
          screen.dispatchEvent(new PointerEvent(type,{pointerId:8,pointerType:"touch",isPrimary:true,
            clientX:left+x,clientY:top+y,bubbles:true,cancelable:true}));
        }
        fire("pointerdown",w-12,12);
        fire("pointermove",w-13,35);
        fire("pointermove",16,h-16);
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const mark=document.querySelector("#aimMark").getBoundingClientRect();
        const error=Math.hypot(mark.x+mark.width/2-left,mark.y+mark.height/2-top-h);
        const lens=document.querySelector("#aimSample");
        const pixels=lens.width;
        if(pixels!==Math.round(lens.getBoundingClientRect().width*3))throw Error("Lens pixel density");
        fire("pointerup",16,h-16);
        if(lens.width||lens.height)throw Error("Lens buffer still allocated");
        return {taps:window.taps,error};
      });
      assert.ok(result.error<1.5,JSON.stringify(result));
      assert.equal(result.taps.length,1);
      assert.equal(result.taps[0].kind,"tap");
      assert.ok(result.taps[0].x<.001 && result.taps[0].y>.999);
      console.log("PASS",process.env.ENGINE,viewport,"bottom-left marker and click agree");
      await page.close();
    }
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
