// Run via isolated_panel.py. Private board, synthetic frames, no system input.
const {webkit,chromium} = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const password = fs.readFileSync(0,"utf8").trim();
const engine = process.env.ENGINE === "webkit" ? webkit : chromium;
async function test(page) {
  const errors = [];
  let requests = 0;
  page.on("pageerror",err=>errors.push(err.message));
  await page.route("**/api/clipboard",route=>{requests++; return route.abort();});
  await page.addInitScript(()=>{
    localStorage.setItem("rs-stream-codec","h264");
    window.RTCPeerConnection = undefined;
    window.receipts = [];
    Object.defineProperty(navigator,"clipboard",{value:{readText:async()=>window.sample}});
    const desc=Object.getOwnPropertyDescriptor(WebSocket.prototype,"onmessage");
    Object.defineProperty(WebSocket.prototype,"onmessage",{...desc,set(fn){
      return desc.set.call(this,!fn?fn:function(e){
        if (this.url.endsWith("/control") && typeof e.data==="string") {
          const data=JSON.parse(e.data);
          if (data.boardPasteSupported) window.ready=true;
          if (data.boardAck) {
            window.receipts.push(data);
            if (window.dropOne) {
              window.dropOne=false;
              return;
            }
            window.release=()=>fn.call(this,e);
            return;
          }
        }
        return fn.call(this,e);
      });
    }});
  });
  await page.goto("http://127.0.0.1:"+process.env.RS_TEST_PORT+"/");
  await page.fill("#password",password);
  await page.locator("form").evaluate(el=>el.requestSubmit());
  await page.waitForFunction(()=>window.ready && document.querySelector("#frameWait")?.hidden);
  const button=id=>page.locator("#"+id).evaluate(el=>el.click());
  const value=async()=>(await page.inputValue("#text")).replaceAll("\u200b","");
  const paste=async text=>{
    await page.evaluate(sample=>{window.sample=sample;window.release=null;},text);
    await page.locator("#pastePhone").tap();
  };
  const log=()=>fs.readFileSync(process.env.RS_TYPING_LOG,"utf8").split("\n").slice(0,-1).map(JSON.parse);
  const receipt=async verified=>{
    await page.waitForFunction(()=>!!window.release,null,{timeout:3000});
    const ack=await page.evaluate(()=>window.receipts.at(-1));
    assert.deepEqual(Object.keys(ack).sort(),["boardAck","revision","verified"]);
    assert.equal(ack.verified,verified);
    assert.equal(log().at(-1).deliveries,ack.boardAck);
  };
  const release=()=>page.evaluate(()=>window.release());
  const send=s=>page.keyboard.insertText(s);
  await button("keyboard");
  const sample="Bir\niki\tİ😀";
  await send("A");
  await paste(sample);
  await send("B");
  await receipt(true);
  assert.deepEqual(log().map(v=>v.value),["A","A"+sample]);
  await release();
  for(let i=0;i<100 && log().length<3;i++) await page.waitForTimeout(10);
  const prefix="A"+sample+"B";
  assert.equal(log().at(-1).value,prefix);
  assert.equal(await value(),prefix);
  const large="İ".repeat(8192);
  await paste(large);
  await receipt(true);
  assert.equal(log().at(-1).value,prefix+large);
  await release();
  const ignored="ignore-paste\nsatır";
  await paste(ignored);
  await send("ş");
  await page.keyboard.press("Enter");
  await receipt(false);
  await release();
  await page.locator("#draftWarning").waitFor({timeout:2500});
  assert.equal(await value(),ignored+"ş");
  assert.equal(log().at(-1).value,prefix+large);
  await button("hideKeyboard");
  await button("keyboard");
  await paste(sample);
  await receipt(true);
  // Lose the receipt, then deliver it too late. No second paste or submit.
  await page.keyboard.press("Enter");
  await page.locator("#draftWarning").waitFor({timeout:7200});
  await release();
  await page.locator("#draftWarning").waitFor({state:"hidden",timeout:1200});
  assert.equal(await value(),sample);
  assert.equal(log().at(-1).value,prefix+large+sample);
  assert.equal(log().at(-1).deliveries,4);
  assert.equal(log().length,6);
  await page.evaluate(()=>{window.dropOne=true;});
  await paste("geç\nonay");
  await receipt(true);
  await release();
  assert.equal(log().length,7);
  assert.equal(log().at(-1).value,prefix+large+sample+"geç\nonay");
  assert.equal(await value(),sample+"geç\nonay");
  assert.equal(await page.locator("#draftWarning").isVisible(),false);
  assert.equal(requests,0);
  assert.deepEqual(errors,[]);
  console.log("PASS",process.env.ENGINE,"ordered native paste, 16 KiB, pending typing, ignored insert and late receipt without retry");
}
(async()=>{
  const browser=await engine.launch({executablePath:engine===chromium?process.env.CHROMIUM_PATH:process.env.WEBKIT_PATH});
  try {await test(await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true}));}
  finally {await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
