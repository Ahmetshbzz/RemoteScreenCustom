// Real panel -> authenticated Rust -> production Swift Input -> private NSTextView.
// Hold only the edit reply, so we can race it against further iPhone-style input.
const {webkit, chromium} = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const password = fs.readFileSync(0,"utf8").trim();
const engine = process.env.ENGINE === "webkit" ? webkit : chromium;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function test(page) {
  const errors = [];
  page.on("pageerror", err => errors.push(err.message));
  await page.addInitScript(() => {
    localStorage.setItem("rs-stream-codec","h264");
    window.replies = [];
    window.receipts = [];
    window.RTCPeerConnection = undefined;
    const descriptor = Object.getOwnPropertyDescriptor(WebSocket.prototype, "onmessage");
    Object.defineProperty(WebSocket.prototype, "onmessage", {...descriptor, set(fn) {
      return descriptor.set.call(this, !fn ? fn : function (e) {
        if (this.url.endsWith("/control") && typeof e.data === "string") {
          const data = JSON.parse(e.data);
          if (data.editAck) {
            window.replies.push({data, send: () => fn.call(this,e)});
            return;
          }
          if (data.pasteAck) {
            window.receipts.push(data);
            if (window.dropFirst) { window.dropFirst=false; return; }
            if (window.holdReceipt) {
              window.deliverReceipt = () => fn.call(this,e);
              return;
            }
          }
        }
        return fn.call(this, e);
      });
    }});
    Object.defineProperty(navigator, "clipboard", {value: {
      writeText: async value => { window.copiedDraft = value; },
      readText: async () => window.sample ?? "pano",
    }});
  });
  await page.goto("http://127.0.0.1:"+process.env.RS_TEST_PORT+"/");
  await page.fill("#password",password);
  await page.locator("form").evaluate(el => el.requestSubmit());
  await page.waitForFunction(() => document.querySelector("#frameWait")?.hidden);
  const button = id => page.locator("#"+id).evaluate(el => el.click());
  const field = page.locator("#text");
  const value = async () => (await field.inputValue()).replaceAll("\u200b","");
  const send = s => page.keyboard.insertText(s);
  const read = () => fs.readFileSync(process.env.RS_TYPING_LOG,"utf8").split("\n").slice(0,-1).map(JSON.parse);
  async function applied(text) {
    for(let n=0;n<100;n++) {
      if(read().at(-1)?.value===text) return;
      await wait(15);
    }
    assert.equal(read().at(-1)?.value, text);
  }
  async function select(start, end) {
    await field.evaluate((el,[start,end]) => el.setSelectionRange(start,end),[start,end]);
  }
  async function clear() {
    await select(0,(await field.inputValue()).length);
    await page.keyboard.press("Backspace");
    await page.waitForFunction(() => window.replies.length, null, {timeout:3000});
  }
  async function reply(ok,canFinish=false) {
    const response = await page.evaluate(() => {
      const next = window.replies.shift();
      next.send();
      return next.data;
    });
    assert.equal(response.accepted,ok);
    assert.deepEqual(Object.keys(response).sort(),canFinish?["accepted","canFinishDelete","editAck"]:["accepted","editAck"]);
    if(canFinish) assert.equal(response.canFinishDelete,true);
  }
  await button("keyboard");
  const suggestions = () => field.evaluate(el=>[el.getAttribute("autocorrect"),el.autocomplete,el.spellcheck]);
  assert.deepEqual(await suggestions(),["on","on",true]);
  await button("privacy");
  assert.deepEqual(await suggestions(),["off","off",false]);
  await button("privacy");
  assert.deepEqual(await suggestions(),["on","on",true]);
  const link = "https://example.invalid/İstanbul";
  const requests = [];
  await page.route("**/api/clipboard", route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({json:{revision:1}});
  });
  await page.evaluate(text => {window.sample=text;},link);
  await page.locator("#pastePhone").tap();
  await applied(link);
  await page.waitForFunction(()=>window.receipts.length===1,null,{timeout:3000});
  const receipt = await page.evaluate(()=>window.receipts[0]);
  assert.equal(receipt.receipt,"verified");
  assert.deepEqual(Object.keys(receipt).sort(),["pasteAck","receipt"]);
  assert.equal(await value(),link);
  assert.deepEqual(requests, [], "Single-line paste must reach the Mac text view without a clipboard request");
  await page.evaluate(()=>{window.sample="pano";});
  await clear();
  await applied("");
  await page.evaluate(()=>{window.sample="yen";});
  await button("pastePhone");
  await page.evaluate(()=>{window.sample="pano";});
  await send("i");
  assert.equal(await value(),"yeni");
  assert.equal(read().at(-1).value,"");
  await reply(true);
  await applied("yeni");
  assert.deepEqual(read().map(r=>r.value),[link,"","yeni"]);
  // Safari commits a chosen QuickType word as a replacement. The trailing
  // space can be delivered separately while the Mac checks the changed span.
  await send(" istanbl");
  await applied("yeni istanbl");
  await field.evaluate(el=>{
    el.setRangeText("İstanbul",5,el.value.length,"end");
    el.dispatchEvent(new InputEvent("input",{inputType:"insertReplacementText",data:"İstanbul",bubbles:true}));
  });
  await send(" ");
  await page.waitForFunction(()=>window.replies.length,null,{timeout:3000});
  await reply(true);
  await applied("yeni İstanbul ");
  assert.equal(await value(),"yeni İstanbul ");
  assert.equal(await page.locator("#draftWarning").isVisible(),false);
  await select(4,14);
  await page.keyboard.press("Backspace");
  await page.waitForFunction(()=>window.replies.length,null,{timeout:3000});
  await reply(true);
  await applied("yeni");

  await send(" İstanbul😀");
  await applied("yeni İstanbul😀");
  await select(5,13);
  await page.keyboard.press("Backspace");
  await page.waitForFunction(() => window.replies.length, null, {timeout:3000});
  await reply(true);
  await applied("yeni 😀");
  assert.equal(await value(),"yeni 😀");
  await select(0,4);
  await button("pastePhone");
  await page.waitForFunction(() => window.replies.length, null, {timeout:3000});
  await reply(true);
  await applied("pano 😀");
  assert.equal(await value(),"pano 😀");
  await clear();
  await reply(true);
  await applied("");

  await send("jdjd jdjdj");
  await applied("jdjd jdjdj");
  await clear();
  await reply(true);
  await applied("");
  assert.equal(await value(),"");
  assert.equal(await page.locator("#draftWarning").isVisible(),false);
  await send("geç seçim");
  await applied("geç seçim");
  await clear();
  await reply(false,true);
  await applied("geç seçim");
  assert.equal(await value(),"geç seçim");
  await page.locator("#finishDelete").tap();
  await page.waitForFunction(()=>window.replies.length,null,{timeout:3000});
  await reply(true);
  await applied("");
  assert.equal(await value(),"");
  assert.equal(await page.locator("#draftWarning").isVisible(),false);
  assert.equal(await page.locator("#finishDelete").isVisible(),false);

  await send("mismatch");
  await clear();
  await reply(false);
  assert.equal(await value(),"mismatch");
  assert.equal(await page.locator("#finishDelete").isVisible(),false);
  assert.equal(await page.locator("#draftWarning").isVisible(),true);
  await applied("mismatch");
  await button("hideKeyboard");
  await button("keyboard");
  await send("mismatch");
  await clear();
  await send("Taslak");
  await reply(false);
  assert.equal(await value(),"Taslak");
  await button("copyDraft");
  assert.equal(await page.evaluate(()=>window.copiedDraft),"Taslak");
  await applied("mismatchmismatch");
  await button("hideKeyboard");
  await button("keyboard");
  await send("mismatch");
  await clear();
  await button("hideKeyboard");
  await button("keyboard");
  await send("s");
  await reply(false);
  assert.equal(await value(),"s");
  assert.equal(await page.locator("#draftWarning").isVisible(),false);
  await applied("mismatchmismatchmismatchs");

  await button("pastePhone");
  await send("on");
  const beforeClipboard = "mismatchmismatchmismatchspanoon";
  await applied(beforeClipboard);
  assert.equal(await value(),"spanoon");
  assert.deepEqual(requests,[]);
  // A delayed multiline clipboard response must never erase more recent typing.
  await page.evaluate(()=>{window.sample="iki\nsatır";});
  let onPosted, posts=0;
  const posted = new Promise(resolve => { onPosted=resolve; });
  await page.route("**/api/clipboard", route => {
    posts++;
    onPosted(route);
  });
  await button("pastePhone");
  const delayed = await posted;
  await send("ş");
  await delayed.fulfill({json:{revision:1}});
  await page.locator("#draftWarning").waitFor();
  assert.equal(await page.locator(".clipNotice").isVisible(),false);
  assert.equal(await value(),"spanooniki\nsatırş");
  assert.equal((await page.locator("#draftWarning").isVisible()),true);
  assert.equal(read().at(-1).value,beforeClipboard);
  assert.equal(posts,1);
  await button("hideKeyboard");
  await button("keyboard");
  const large = "🌙".repeat(300);
  await page.evaluate(text=>{window.sample=text;},large);
  await page.route("**/api/clipboard",route=>route.fulfill({json:{revision:2,verified:false}}));
  await button("pastePhone");
  await page.locator("#draftWarning").waitFor();
  assert.equal(await value(),large);
  await button("copyDraft");
  assert.equal(await page.evaluate(()=>window.copiedDraft),large);
  assert.equal(read().at(-1).value,beforeClipboard);

  // Use the real HTTP endpoint and helper launch, even for a target that
  // ignores the shortcut. Only the Mac desktop and phone clipboard are fakes.
  await page.unroute("**/api/clipboard");
  const pasteLog = path.join(path.dirname(process.env.RS_TYPING_LOG), "paste.json");
  let clipboardCalls = 0;
  page.on("request", req => { if(req.url().endsWith("/api/clipboard")) clipboardCalls++; });
  for (const [sample, expected] of [["satır 1\nsatır 2 🚀",true],["ignore-paste\nikinci",false]]) {
    await button("hideKeyboard");
    await button("keyboard");
    await page.evaluate(text=>{window.sample=text;},sample);
    const response = page.waitForResponse(res=>res.url().endsWith("/api/clipboard"),{timeout:5000});
    await page.locator("#pastePhone").tap();
    const result = await (await response).json();
    assert.deepEqual(Object.keys(result).sort(),["revision","verified"]);
    assert.equal(result.verified,expected);
    const actual = JSON.parse(fs.readFileSync(pasteLog,"utf8"));
    assert.deepEqual(actual,{deliveries:1,value:expected?sample:""});
    if (expected) await page.locator(".clipNotice").getByText(/alana eklendi/).waitFor({timeout:3000});
    else {
      await page.locator("#confirmPaste").waitFor({timeout:3000});
      assert.equal(await page.locator(".clipNotice").isVisible(),false);
    }
    assert.equal(await value(),sample);
    assert.equal(await page.locator("#draftWarning").isVisible(),!expected);
  }
  assert.equal(clipboardCalls,2);
  // Do not leak an earlier clipboard read into a newly selected field.
  await button("hideKeyboard");
  await button("keyboard");
  await page.evaluate(()=>{
    navigator.clipboard.readText = () => new Promise(resolve => { window.finishRead=resolve; });
  });
  await page.locator("#pastePhone").tap();
  await page.waitForFunction(()=>window.finishRead!==undefined,null,{timeout:2000});
  await button("hideKeyboard");
  await button("keyboard");
  await page.evaluate(()=>window.finishRead("wrong field"));
  await page.locator(".clipNotice").getByText(/İmleci/).waitFor({timeout:2500});
  assert.equal(await value(),"");

  // A pending background Mac -> phone copy used to swallow the first tap.
  // Test the largest allowed inline paste while the background read is held.
  const boundary = "İş😀".repeat(128);
  let onCopy;
  const copyRequest = new Promise(resolve => { onCopy=resolve; });
  await page.route("**/api/clipboard", route=>onCopy(route));
  await page.evaluate(sample=>{
    navigator.clipboard.readText=async()=>sample;
    navigator.clipboard.write=async([item])=>{await item.getType("text/plain");window.autoCopied=true;};
    Object.defineProperty(navigator,"userActivation",{value:{isActive:true}});
    window.dispatchEvent(new CustomEvent("clipboard-change",{detail:{clipboard:400,available:true}}));
  },boundary);
  const background = await copyRequest;
  assert.equal(background.request().postDataJSON().operation,"copy");
  await page.locator("#pastePhone").tap();
  await applied(beforeClipboard+boundary);
  await background.fulfill({json:{revision:400,text:"background"}});
  assert.equal(await value(),boundary);
  await clear();
  await reply(true);
  await applied(beforeClipboard);
  assert.equal(await value(),"");
  assert.equal(await page.evaluate(()=>!!window.autoCopied),false);
  assert.equal(clipboardCalls,3);

  // A field that ignores the key events must retain the entire draft including
  // newer text. A late failure must never write or submit into another field.
  const hold = async text=>{
    await page.evaluate(sample=>{
      window.holdReceipt=true;
      window.deliverReceipt=null;
      navigator.clipboard.readText=async()=>sample;
    },text);
    await page.locator("#pastePhone").tap();
    await page.waitForFunction(()=>!!window.deliverReceipt,null,{timeout:3000});
    return page.evaluate(()=>window.receipts.at(-1).receipt);
  };
  const release=()=>page.evaluate(()=>{window.holdReceipt=false;window.deliverReceipt();});
  assert.equal(await hold("ignored-typing"),"mismatch");
  await send("ş");
  await page.keyboard.press("Enter");
  await release();
  await page.locator("#draftWarning").waitFor({timeout:2500});
  assert.equal(await value(),"ignored-typingş");
  assert.equal(await page.locator("#confirmPaste").isVisible(),false);
  await applied(beforeClipboard);
  await button("hideKeyboard");
  await button("keyboard");
  assert.equal(await hold("ignored-typing"),"mismatch");
  await button("hideKeyboard");
  await button("keyboard");
  await send("T");
  await release();
  await applied(beforeClipboard+"T");
  assert.equal(await value(),"T");
  assert.equal(await page.locator("#draftWarning").isVisible(),false);
  assert.equal(await hold("no-range"),"unavailable");
  await page.keyboard.press("Enter");
  await release();
  await page.locator("#feedback").getByText(/Mac’ten kontrol et/).waitFor({timeout:2500});
  await send("!");
  await applied(beforeClipboard+"Tno-range!");
  assert.equal(await value(),"Tno-range!");
  let actual = beforeClipboard+"Tno-range!";
  // The editor inserts once but AX still reports the old end of the field.
  assert.equal(await hold("late-caret"),"verified");
  await page.keyboard.press("Enter");
  await page.locator('[data-key="Enter"]').tap();
  await release();
  actual += "late-caret";
  await applied(actual);
  assert.equal(await page.locator("#draftWarning").isVisible(),false);
  // Lose one reply. Ask for its result, never send the paste again.
  const beforeDrop = read().length;
  await page.evaluate(()=>{
    window.dropFirst=true;
    window.receipts=[];
    navigator.clipboard.readText=async()=>"kayıp";
  });
  await page.locator("#pastePhone").tap();
  await page.waitForFunction(()=>window.receipts.length===2,null,{timeout:3400});
  const [first,second]=await page.evaluate(()=>window.receipts);
  assert.deepEqual(first,second);
  actual += "kayıp";
  await applied(actual);
  assert.equal(read().length,beforeDrop+1);
  assert.equal(await page.locator("#draftWarning").isVisible(),false);
  // Suppress both replies until the deadline. A late success unlocks only
  // this field, without dispatching the old Enter or moving the Mac caret.
  assert.equal(await hold("gecikme"),"verified");
  await page.keyboard.press("Enter");
  await page.locator("#confirmPaste").waitFor({timeout:4800});
  await release();
  await page.locator("#draftWarning").waitFor({state:"hidden",timeout:1000});
  actual += "gecikme";
  await applied(actual);
  assert.equal(await field.evaluate(el=>el===document.activeElement),true);
  // Simulate a successful insert into an editor whose result is unreadable.
  assert.equal(await hold("unreadable-result"),"mismatch");
  await page.keyboard.press("Enter");
  await release();
  await page.locator("#confirmPaste").tap();
  await send("!");
  actual += "unreadable-result!";
  await applied(actual);
  assert.equal(await value(),actual.slice(beforeClipboard.length));
  assert.equal(read().length,beforeDrop+4);
  assert.equal(await page.locator("#draftWarning").isVisible(),false);
  const rows = read().length;
  await field.evaluate(el=>{
    for (const inputType of ["insertLineBreak","insertParagraph"]) {
      el.dispatchEvent(new InputEvent("beforeinput",{inputType,bubbles:true,cancelable:true}));
      el.setRangeText("\n",el.value.length,el.value.length,"end");
      el.dispatchEvent(new InputEvent("input",{inputType,bubbles:true}));
    }
    el.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",code:"Enter",bubbles:true,cancelable:true}));
    document.querySelector('[data-key="Enter"]').click();
  });
  assert.equal(await value(),actual.slice(beforeClipboard.length));
  assert.equal(await field.isVisible(),true);
  await send("x");
  await applied(actual+"x");
  assert.equal(read().length,rows+1);
  assert.equal(read().at(-1).returns,0);
  for (const count of [1,2]) {
    if (count === 1) await page.keyboard.press("Enter");
    else {
      await button("keyboard");
      await page.locator('[data-key="Enter"]').tap();
    }
    await field.waitFor({state:"hidden",timeout:2000});
    for(let n=0;n<100 && read().at(-1).returns<count;n++) await wait(10);
    assert.equal(read().at(-1).returns,count);
  }
  assert.equal(read().length,rows+3);
  console.log("PASS",process.env.ENGINE,"no implicit or deferred Return, one native Return per explicit key or tap");
  assert.equal(clipboardCalls,3);
  assert.deepEqual(errors,[]);
  console.log("PASS",process.env.ENGINE,"first tap, ordered edits, queued paste, draft recovery, verified and ignored native paste, stale focus, background copy and 512 UTF-16 units");
}
(async()=>{
  const browser = await engine.launch({executablePath:engine===chromium?process.env.CHROMIUM_PATH:process.env.WEBKIT_PATH});
  try { await test(await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true})); }
  finally { await browser.close(); }
})().catch(err=>{console.error(err);process.exitCode=1;});
