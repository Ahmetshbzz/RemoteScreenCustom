// Real panel -> authenticated Rust -> production Swift Input -> private NSTextView.
// Hold only the edit reply, so we can race it against further iPhone-style input.
const {webkit, chromium} = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const password = fs.readFileSync(0,"utf8").trim();
const engine = process.env.ENGINE === "webkit" ? webkit : chromium;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function test(page) {
  const errors = [];
  page.on("pageerror", err => errors.push(err.message));
  await page.addInitScript(() => {
    localStorage.setItem("rs-stream-codec","h264");
    window.replies = [];
    window.RTCPeerConnection = undefined;
    const descriptor = Object.getOwnPropertyDescriptor(WebSocket.prototype, "onmessage");
    Object.defineProperty(WebSocket.prototype, "onmessage", {...descriptor, set(fn) {
      return descriptor.set.call(this, !fn ? fn : function (e) {
        if (this.url.endsWith("/control") && typeof e.data === "string" && JSON.parse(e.data).editAck) {
          window.replies.push({data: JSON.parse(e.data), send: () => fn.call(this,e)});
          return;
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
  async function reply(ok) {
    const response = await page.evaluate(() => {
      const next = window.replies.shift();
      next.send();
      return next.data;
    });
    assert.equal(response.accepted,ok);
    assert.deepEqual(Object.keys(response).sort(),["accepted","editAck"]);
  }
  await button("keyboard");
  const link = "https://example.invalid/İstanbul";
  const requests = [];
  await page.route("**/api/clipboard", route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({json:{revision:1}});
  });
  await page.evaluate(text => {window.sample=text;},link);
  await button("pastePhone");
  await applied(link);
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

  await send("mismatch");
  await clear();
  await reply(false);
  assert.equal(await value(),"mismatch");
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
  await applied("mismatchmismatchmismatchspanoon");
  assert.equal(await value(),"spanoon");
  assert.deepEqual(requests,[]);
  // A delayed multiline clipboard response must never erase more recent typing.
  await page.evaluate(()=>{window.sample="iki\nsatır";});
  let complete, posts=0;
  const posted = new Promise(resolve => {
    page.route("**/api/clipboard", route => {
      posts++;
      complete = () => route.fulfill({json:{revision:1}});
      resolve();
    });
  });
  await button("pastePhone");
  await posted;
  await send("ş");
  await complete();
  await page.locator(".clipNotice").getByText(/doğrulanamadı/).waitFor();
  assert.equal(await value(),"spanooniki\nsatırş");
  assert.equal((await page.locator("#draftWarning").isVisible()),true);
  assert.equal(read().at(-1).value,"mismatchmismatchmismatchspanoon");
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
  assert.equal(read().at(-1).value,"mismatchmismatchmismatchspanoon");
  assert.deepEqual(errors,[]);
  console.log("PASS",process.env.ENGINE,"guarded URL and middle deletion, queued typing, rejected and stale ACKs, draft copy, late paste");
}
(async()=>{
  const browser = await engine.launch({executablePath:engine===chromium?process.env.CHROMIUM_PATH:process.env.WEBKIT_PATH});
  try { await test(await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true})); }
  finally { await browser.close(); }
})().catch(err=>{console.error(err);process.exitCode=1;});
