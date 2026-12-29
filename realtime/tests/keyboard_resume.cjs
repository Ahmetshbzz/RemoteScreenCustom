// Synthetic frames and a private NSTextView survive simulated Safari interruptions.
const {webkit,chromium}=require("playwright");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const password=fs.readFileSync(0,"utf8").trim();
const engine=process.env.ENGINE==="webkit"?webkit:chromium;
const baseline=process.env.RS_EXPECT_BASELINE==="1";
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function test(page){
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.addInitScript(()=>{
    window.RTCPeerConnection=undefined;
    localStorage.setItem("rs-stream-codec","h264");
    Object.defineProperty(navigator,"maxTouchPoints",{value:5});
    Object.defineProperty(navigator,"clipboard",{value:{readText:async()=>"✅"}});
    window.links=0;
    window.WebSocket=class extends WebSocket {
      constructor(url,...args){
        super(url,...args);
        if(url.endsWith("/control")){ window.control=this; window.links++; }
      }
      send(data) {
        if(this===window.frozenControl) return;
        super.send(data);
      }
      close(...args) {
        if(this!==window.frozenControl) super.close(...args);
      }
      set onmessage(fn){
        super.onmessage=!fn?fn:e=>{
          if(this.url.endsWith("/control")){
            const m=JSON.parse(e.data);
            if (m.pong!=null && window.slow) return setTimeout(()=>fn.call(this,e),2300);
            if (m.pasteAck && window.pauseAck) {window.release=()=>fn.call(this,e);return;}
          }
          if(this.url.endsWith("/video") && window.noVideo)return;
          fn.call(this,e);
        };
      }
    };
    window.hidePage=()=>{
      Object.defineProperty(document,"hidden",{value:true,configurable:true});
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("pagehide"));
      document.querySelector("#text").blur();
    };
    window.showPage=()=>{
      Object.defineProperty(document,"hidden",{value:false,configurable:true});
      document.dispatchEvent(new Event("visibilitychange"));
      for(const event of ["pageshow","focus","online"])window.dispatchEvent(new Event(event));
    };
  });
  await page.goto("http://127.0.0.1:"+process.env.RS_TEST_PORT+"/");
  await page.fill("#password",password);
  const live=()=>page.waitForFunction(()=>document.querySelector("#frameWait")?.hidden && window.control?.readyState===1,null,{timeout:12000});
  await page.locator("form").evaluate(form=>form.requestSubmit());
  await live();
  const field=page.locator("#text");
  const click=id=>page.locator("#"+id).evaluate(el=>el.click());
  const value=async()=>(await field.inputValue()).replaceAll("\u200b","");
  const links=()=>page.evaluate(()=>window.links);
  const read=()=>fs.readFileSync(process.env.RS_TYPING_LOG,"utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
  async function applied(text){
    for(let n=0;n<120;n++){
      if(read().at(-1)?.value===text)return;
      await delay(15);
    }
    assert.equal(read().at(-1)?.value,text);
  }
  const insert=async s=>{await field.tap();await page.keyboard.insertText(s);};
  await click("keyboard");
  const initial="İzmir s";
  await insert(initial);
  await applied(initial);
  await field.evaluate(el=>el.blur());
  await delay(350);
  const afterBlur=await value();
  if(baseline && !afterBlur){
    await click("keyboard");
    await insert("y");
  } else if(!baseline) assert.equal(afterBlur,initial);
  await page.evaluate(()=>{window.slow=true;hidePage();});
  await delay(540);
  await page.evaluate(()=>showPage());
  await live();
  await delay(2600);
  await page.evaluate(()=>{window.slow=false;});
  await live();
  if (baseline) {
    console.log("baseline",process.env.ENGINE,{afterBlur,afterReturn:await value(),controls:await links()});
    assert.equal(afterBlur,"");assert.ok(await links()>1);
    return;
  }
  assert.equal(await links(),1,"a live frame with a slow pong must not tear down the stream");
  assert.equal(await value(),initial);
  assert.equal(await field.isVisible(),true);
  await insert("a");
  await applied(initial+"a");
  await page.keyboard.press("Backspace");
  await applied(initial);
  await page.evaluate(()=>{window.noVideo=true;hidePage();});
  await delay(480);
  await page.evaluate(()=>showPage());
  await delay(2200);
  await page.evaluate(()=>{window.noVideo=false;});
  await live();
  assert.equal(await links(),1,"a slow first frame with a fresh pong must get time to arrive");
  assert.equal(await value(),initial);
  const reconnect=async hidden=>{
    const before=await links();
    if(hidden){await page.evaluate(()=>hidePage());await delay(460);}
    await page.evaluate(()=>control.close());
    await delay(180);
    if(hidden)await page.evaluate(()=>showPage());
    await page.waitForFunction(n=>window.links>n,before);
    await live();
    assert.equal(await links(),before+1);
  };
  for(const hidden of [false,true]){
    await reconnect(hidden);
    assert.equal(await value(),initial);
    assert.equal(await field.isVisible(),true);
    await insert("x");
    await applied(initial+"x");
    await page.keyboard.press("Backspace");
    await applied(initial);
  }
  // Simulate a new network after iOS froze the tab before suspend could
  // leave it. The server still sees an open TCP connection, but no ping.
  const beforeFreeze=await links();
  await page.evaluate(()=>{window.frozenControl=window.control;});
  await delay(6800);
  await page.evaluate(()=>frozenControl.dispatchEvent(new CloseEvent("close")));
  await page.waitForFunction(()=>window.control!==window.frozenControl &&
    window.frozenControl.readyState===3,null,{timeout:4500});
  await live();
  assert.equal(await links(),beforeFreeze+1);
  assert.equal(await value(),initial);
  await insert("z");
  await applied(initial+"z");
  await page.keyboard.press("Backspace");
  await applied(initial);
  await page.evaluate(()=>{window.pauseAck=true;});
  await click("pastePhone");
  await page.waitForFunction(()=>!!window.release);
  await field.focus();
  await page.keyboard.insertText("ş");
  await page.keyboard.press("Enter");
  await page.evaluate(()=>hidePage());
  await delay(450);
  await page.evaluate(()=>{window.release();showPage();});
  await live();
  await delay(200);
  assert.equal(await value(),initial+"✅ş");
  assert.equal(read().at(-1).value,initial+"✅","no replay or queued Enter across a background trip");
  assert.equal(await page.locator("#draftWarning").isVisible(),true);
  await click("hideKeyboard");
  assert.equal(await value(),"");
  await click("keyboard");
  await click("privacy");
  await page.evaluate(()=>hidePage());
  await delay(450);
  await page.evaluate(()=>showPage());
  await live();
  assert.equal(await field.isVisible(),false);
  assert.equal(await value(),"");
  await click("keyboard");
  await click("privacy");
  await insert("taslak");
  await click("logout");
  await page.waitForSelector("#password");
  assert.equal(await value(),"");
  assert.deepEqual(errors,[]);
  console.log("PASS",process.env.ENGINE,"blur, delayed pong/frame, foreground and hidden socket replacement, pending paste, privacy and logout");
}
(async()=>{
 const browser=await engine.launch({executablePath:engine===chromium?process.env.CHROMIUM_PATH:process.env.WEBKIT_PATH});
 try {await test(await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true}));}
 finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
