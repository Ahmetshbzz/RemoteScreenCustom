// Simulate a previously loaded build on reconnect. Keep the document, actual
// server and authentication intact until the user explicitly refreshes.
const {chromium,webkit} = require("playwright");
const assert = require("node:assert/strict");
const password = require("node:fs").readFileSync(0,"utf8").trim();
const engine = process.env.ENGINE==="webkit"?webkit:chromium;
const root = "http://127.0.0.1:"+process.env.RS_TEST_PORT+"/";
(async()=>{
  const browser = await engine.launch({executablePath:engine===chromium?process.env.CHROMIUM_PATH:process.env.WEBKIT_PATH});
  try {
    const page=await browser.newPage({viewport:{width:375,height:812},isMobile:true,hasTouch:true});
    const errors=[];
    let documents=0;
    page.on("pageerror",error=>errors.push(error.message));
    page.on("request",req=>{if(req.isNavigationRequest())documents++;});
    await page.addInitScript(()=>{
      window.RTCPeerConnection=undefined;
      localStorage.setItem("rs-stream-codec","h264");
      window.WebSocket=class extends WebSocket {
        constructor(url,...args) {
          super(url,...args);
          if(url.endsWith("/control"))window.controlSocket=this;
        }
      };
    });
    const live = ()=>page.waitForFunction(()=>document.querySelector("#frameWait")?.hidden,null,{timeout:15000});
    const notice=page.locator("#updateNotice");
    await page.goto(root);
    await page.fill("#password",password);
    await page.locator("form").evaluate(el=>el.requestSubmit());
    await live();
    assert.equal(await notice.isVisible(),false);
    for(const asset of ["app.js","style.css"]){
      const count=documents;
      if (asset==="style.css")await page.setViewportSize({width:844,height:390});
      await page.evaluate(name=>{
        const script=document.querySelector("script[src]");
        const style=document.querySelector('link[rel="stylesheet"]');
        window.loadedAssets??=[script.src,style.href];
        script.src=window.loadedAssets[0];
        style.href=window.loadedAssets[1];
        const old="/"+name+"?v="+"a".repeat(64);
        if(name==="app.js")script.src=old;
        else style.href=old;
        window.previous=window.controlSocket;
        window.previous.close();
      },asset);
      await page.waitForFunction(()=>window.controlSocket!==window.previous,null,{timeout:8000});
      await live();
      await notice.waitFor({timeout:2000});
      const placement=await notice.boundingBox();
      const screen=await page.locator("#viewport").boundingBox();
      assert.ok(placement.width>=240 && placement.y+placement.height <= screen.y+1);
      assert.ok(screen.height>200);
      await page.locator("#keyboard").tap();
      await page.keyboard.insertText("taslak");
      assert.equal(await notice.isVisible(),false);
      await page.waitForTimeout(250);
      assert.equal(documents,count,"no unsolicited navigation");
      assert.equal(await page.locator("#text").inputValue(),"taslak");
      await page.locator("#hideKeyboard").tap();
      await notice.waitFor({timeout:2000});
      if(asset==="app.js"){
        await notice.getByRole("button",{name:"Daha sonra"}).tap();
        assert.equal(await notice.isVisible(),false);
        assert.equal(documents,count);
      }else{
        await Promise.all([page.waitForEvent("load"),notice.getByRole("button",{name:"Yenile"}).tap()]);
        await live();
        assert.equal(await notice.isVisible(),false);
        assert.equal(documents,count+1);
      }
    }
    assert.deepEqual(errors,[]);
    console.log("PASS",process.env.ENGINE,"versioned JS and CSS, update notice, draft protected, dismiss and refresh");
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
