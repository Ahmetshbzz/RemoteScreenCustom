// Yerel test sunucusunda görüntüyü al, deneme girdilerini Mac'e göndermeden yakala.
const assert = require("node:assert/strict");
const { webkit, chromium } = require("playwright");
const password = require("node:fs").readFileSync(0, "utf8").trim();
const engine = process.env.ENGINE === "chromium" ? chromium : webkit;
(async () => {
  const browser = await engine.launch({
    executablePath:
      engine === webkit ? process.env.WEBKIT_PATH : process.env.CHROMIUM_PATH,
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => {
      window.RTCPeerConnection = undefined;
      window.decoderHints=[];
      const configure=window.VideoDecoder.prototype.configure;
      window.VideoDecoder.prototype.configure=function(config){
        decoderHints.push(config.hardwareAcceleration??"default");
        return configure.call(this,config);
      };
      localStorage.setItem("rs-audio-speaker", "off");
      const send = WebSocket.prototype.send;
      window.commands = [];
      WebSocket.prototype.send = function (data) {
        if (typeof data === "string" && data.startsWith("{")) {
          const message = JSON.parse(data);
          if (message.kind) {
            commands.push(message);
            return;
          }
        }
        return send.call(this, data);
      };
    });
    await page.goto(`http://127.0.0.1:${process.env.RS_TEST_PORT || 8896}/`);
    await page.fill("#password", password);
    await page.locator("form").evaluate((el) => el.requestSubmit());
    await page.waitForFunction(
      () => document.querySelector("#frameWait")?.hidden,
    );
    const hints=await page.evaluate(()=>decoderHints);
    assert(hints.includes("prefer-hardware"),"actual Decoder.configure must request hardware preference");
    console.log("DECODER",engine.name(),"real configure hints",hints.join(","));
    const screen = page.locator("#screen");
    const menu=page.locator("#desktopMenu");
    const openMenu=async()=>{
      if(await menu.getAttribute("aria-expanded")!=="true")await menu.click();
    };
    assert.ok(await menu.isVisible(),JSON.stringify(await page.evaluate(()=>[matchMedia("(hover:hover)").matches, matchMedia("(pointer:fine)").matches])));
    assert.ok(!await page.locator(".controls").isVisible());
    const r = await screen.boundingBox();
    assert.deepEqual(r,{x:0,y:0,width:1280,height:800});
    await openMenu();
    assert.ok(await page.locator("#settings").isVisible());
    if(process.env.CHECK_LAYOUT)await page.screenshot({path:"target/drop-"+engine.name()+".png"});
    await page.keyboard.press("Escape");
    assert.equal(await menu.getAttribute("aria-expanded"),"false");
    const x = r.x + r.width / 2,
      y = r.y + r.height / 2;
    await page.mouse.move(x, y);
    await page.waitForFunction(() => commands.some((c) => c.kind === "move"));
    const cursor=()=>screen.evaluate(el=>getComputedStyle(el).cursor);
    assert.equal(await cursor(),"none");
    await page.mouse.move(640,8);
    assert.notEqual(await menu.evaluate(el=>getComputedStyle(el).cursor),"none");
    await page.mouse.move(x,y);
    await page.mouse.click(x, y, { button: "right" });
    await page.mouse.dblclick(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y + 45, { steps: 4 });
    await page.mouse.up();
    await page.mouse.wheel(13, 50);
    await page.waitForFunction(() => commands.some((c) => c.kind === "scroll"));
    for (const key of [
      "e",
      "Control+c",
      "Control+v",
      "Meta+x",
      "Control+Shift+z",
      "Control+ArrowUp",
      "Shift+ArrowRight",
    ])
      await page.keyboard.press(key);
    const sent = await page.evaluate(() => commands);
    const kinds = sent.map((c) => c.kind);
    for (const kind of [
      "right",
      "dragStart",
      "dragMove",
      "dragEnd",
      "text",
      "scroll",
    ])
      assert(kinds.includes(kind), kind);
    assert.equal(sent.find((c) => c.kind === "text").text, "e");
    assert.equal(sent.filter((c) => c.kind === "tap").length, 2);
    assert(sent.some((c) => c.clicks === 2));
    assert(sent.some((c) => c.kind === "scroll" && c.dy < 0 && c.dx < 0));
    assert.deepEqual(
      sent.filter((c) => c.kind === "shortcut").map((c) => c.key),
      ["copy", "paste", "cut", "redo", "mission"],
    );
    assert(sent.some((c) => c.key === "ArrowRight" && c.shift));
    await screen.dispatchEvent("keydown",{key:"Enter",code:"Enter"});
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    assert.equal(await page.evaluate(()=>commands.filter(c=>c.key==="Enter").length),1,
      "Only the initial explicit Return may be sent");
    await page.keyboard.press("Shift+Escape");
    assert.notEqual(await cursor(),"none");
    const releasedCount=await page.evaluate(()=>commands.length);
    await page.mouse.move(x+1,y);
    await page.mouse.wheel(0,64);
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(()=>commands.length),releasedCount,"released Mac receives no pointer events");
    await page.keyboard.press("u");
    assert.equal(
      await page.evaluate(
        () => commands.filter((c) => c.kind === "text").length,
      ),
      1,
    );
    await page.mouse.click(x,y);
    assert.equal(await cursor(),"none");
    await screen.dispatchEvent("wheel", {
      ctrlKey: true,
      clientX: x,
      clientY: y,
      deltaY: -100,
    });
    await page.waitForFunction(
      () => document.querySelector("#zoomValue").textContent !== "2×",
    );
    await openMenu();
    await page.click("#desktopZoom");
    await openMenu();
    if (await page.locator("#fullscreen").isVisible()) {
      await page.click("#fullscreen");
      await page.waitForFunction(() => !!document.fullscreenElement);
      // The fullscreen promise resolves before React commits the menu close.
      await page.locator('#desktopMenu[aria-expanded="false"]').waitFor();
      await openMenu();
      await page.click("#fullscreen");
      await page.waitForFunction(() => !document.fullscreenElement);
      await page.locator('#desktopMenu[aria-expanded="false"]').waitFor();
      console.log("PASS fullscreen enter and exit");
    }
    await openMenu();
    await page.click("#settings");
    await page.locator("button").filter({ hasText: "Önceki masaüstü" }).click();
    await page
      .locator("button")
      .filter({ hasText: "Sonraki masaüstü" })
      .click();
    assert.deepEqual(
      await page.evaluate(() =>
        commands
          .filter((c) => c.kind === "shortcut")
          .slice(-2)
          .map((c) => c.key),
      ),
      ["left", "right"],
    );
    await page.locator(".settings .metricTitle button").click();
    for (const [width, height] of [
      [390, 844],
      [820, 1180],
      [1366, 768],
    ]) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({
        colorScheme: width === 820 ? "dark" : "light",
      });
      await page.waitForTimeout(180);
      if(width===1366){
        await page.mouse.click(620,380);
        await page.mouse.move(2,380);
        assert.notEqual(await cursor(),"none");
        await page.mouse.move(620,380);
        assert.equal(await cursor(),"none");
      }
      const controls = page.locator(".controls");
      assert(await controls.evaluate((el) => el.scrollWidth <= el.clientWidth));
      assert((await screen.boundingBox()).height > 200);
      if (process.env.CHECK_LAYOUT && await controls.isVisible())
        await controls.screenshot({ path: "target/controls-" + width + ".png" });
    }
    if (engine === chromium) {
      await page.setViewportSize({width:390,height:844});
      const cdp=await page.context().newCDPSession(page);
      await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});
      await page.waitForTimeout(200);
      const rect=await screen.boundingBox();
      const tx=rect.x+rect.width/2,ty=rect.y+rect.height/2+45;
      const touch=async(type,y)=>cdp.send("Input.dispatchTouchEvent",{type,touchPoints:type==="touchEnd"?[]:[{x:tx,y,id:1}]});
      await page.evaluate(()=>{commands.length=0;});
      await touch("touchStart",ty);
      await touch("touchMove",ty-32);
      await touch("touchMove",ty-72);
      await touch("touchEnd",ty-72);
      const released=await page.evaluate(()=>commands.filter(c=>c.kind==="scroll").length);
      await page.waitForTimeout(180);
      const scrolls=await page.evaluate(()=>commands.filter(c=>c.kind==="scroll"));
      assert(scrolls.length>released,`Touch flick must keep scrolling after release: ${released} -> ${scrolls.length}`);
      assert(Math.abs(scrolls.reduce((sum,c)=>sum+c.dy,0))>100,"A fast 72px swipe should travel visibly faster and farther");
      assert(scrolls.every(c=>c.dy<0),"Momentum keeps its natural direction");
      await touch("touchStart",ty);
      const stopped=await page.evaluate(()=>commands.filter(c=>c.kind==="scroll").length);
      await page.waitForTimeout(220);
      assert.equal(await page.evaluate(()=>commands.filter(c=>c.kind==="scroll").length),stopped,"New touch stops momentum");
      await touch("touchEnd",ty);
      await page.locator('#precision').click();
      await page.evaluate(()=>{commands.length=0;});
      await touch('touchStart',ty);
      await page.locator('#aimLens').waitFor({state:'visible'});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:tx+24,y:ty-15,id:1}]});
      assert.equal(await page.evaluate(()=>commands.filter(c=>c.kind==='tap'||c.kind==='scroll').length),0,'Precision mode aims without clicking');
      await touch('touchEnd',ty-15);
      await page.waitForFunction(()=>commands.some(c=>c.kind==='tap'));
      assert.equal(await page.evaluate(()=>commands.filter(c=>c.kind==='tap').length),1,'Precision release clicks exactly once');
      await page.locator('#aimLens').waitFor({state:'hidden'});
      await page.locator('#precision').click();
      console.log('PASS Chromium trusted precision aiming, single release tap, lens hides');
      await cdp.detach();
      console.log("PASS Chromium trusted touch flick and interruption");
    }
    assert.deepEqual(errors, []);
    console.log(
      "PASS",
      engine.name(),
      "desktop input, keyboard focus, zoom and responsive controls",
    );
    await page.locator("#logout").evaluate((el) => el.click());
    await page.waitForSelector("#password");
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
