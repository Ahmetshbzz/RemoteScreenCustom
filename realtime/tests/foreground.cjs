// Run against an isolated loopback instance with Playwright installed.
// Pass its temporary test password through stdin. Never target a live session.
const { webkit } = require("playwright");
const assert = require("node:assert/strict");
const password = require("node:fs").readFileSync(0, "utf8").trim();
async function check(browser, path, delay) {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript((transport) => {
    Object.defineProperty(navigator, "maxTouchPoints", { value: 5 });
    if (transport === "WS") window.RTCPeerConnection = undefined;
    // Check the command without opening a real context menu on the test Mac.
    window.rightClicks = [];
    for (const proto of [
      WebSocket.prototype,
      window.RTCDataChannel?.prototype,
    ]) {
      if (!proto) continue;
      const original = proto.send;
      proto.send = function (data) {
        if (typeof data === "string" && data.includes('"kind":"right"')) {
          window.rightClicks.push(JSON.parse(data));
          return;
        }
        return original.call(this, data);
      };
    }
  }, path);
  await page.goto("http://127.0.0.1:8896/");
  await page.fill("#password", password);
  await page.locator("form").evaluate((el) => el.requestSubmit());
  const waitForFrame = () =>
    page.waitForFunction(
      (transport) =>
        document.querySelector("#status")?.textContent.startsWith(transport) &&
        document.querySelector("#frameWait")?.hidden,
      path,
    );
  await waitForFrame();
  // Simulate Safari panning down to reveal the text field.
  await page.evaluate(() => {
    document.querySelector("#keyboard").click();
    Object.defineProperties(visualViewport, {
      height: { value: 450, configurable: true },
      offsetTop: { value: 318, configurable: true },
    });
    visualViewport.dispatchEvent(new Event("resize"));
  });
  const bounds = await page.evaluate(() => {
    const viewport = document
      .querySelector("#viewport")
      .getBoundingClientRect();
    const editor = document.querySelector("#text").getBoundingClientRect();
    return [viewport.top, viewport.height, editor.bottom];
  });
  assert(
    bounds[0] >= 318 && bounds[1] > 100 && bounds[2] <= 768,
    JSON.stringify(bounds),
  );
  await page.evaluate(() => {
    delete visualViewport.height;
    delete visualViewport.offsetTop;
    document.querySelector("#hideKeyboard").click();
    visualViewport.dispatchEvent(new Event("resize"));
    document.querySelector("#zoom").click();
  });
  const center = () =>
    page.evaluate(() => {
      const r = document.querySelector("#viewport").getBoundingClientRect();
      const screen = document.querySelector("#screen").getBoundingClientRect();
      return (r.left + r.width / 2 - screen.left) / screen.width;
    });
  await page.evaluate(() => {
    const viewport = document.querySelector("#viewport");
    for (const [name, dx] of [
      ["touchstart", 0],
      ["touchmove", -126],
      ["touchend", 0],
    ]) {
      const event = new Event(name, { cancelable: true });
      event.touches =
        name === "touchend"
          ? []
          : [180, 270].map((x) => ({ clientX: x + dx, clientY: 360 }));
      viewport.dispatchEvent(event);
    }
  });
  await page.evaluate(() => {
    const viewport = document.querySelector("#viewport");
    function fingers(name, distance) {
      const event = new Event(name, { cancelable: true });
      event.touches = distance
        ? [-1, 1].map((sign) => ({
            clientX: 195 + (sign * distance) / 2,
            clientY: 360,
          }))
        : [];
      viewport.dispatchEvent(event);
    }
    fingers("touchstart", 60);
    fingers("touchmove", 320);
    fingers("touchend", 0);
    fingers("touchstart", 90);
    fingers("touchmove", 102);
    fingers("touchend", 0);
  });
  const before = await center();
  const clicks = await page.evaluate(() => window.rightClicks);
  assert.equal(clicks.length, 1);
  assert(Math.abs(before - clicks[0].x) < 0.005);
  assert(before > 0.6, String(before));
  const visibility = (hidden) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "hidden", { value, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event(value ? "pagehide" : "pageshow"));
    }, hidden);
  const initial = await page.evaluate(() => performance.timeOrigin);
  await visibility(true);
  await page.waitForTimeout(delay);
  assert.deepEqual(errors, []);
  await visibility(false);
  await waitForFrame();
  assert.equal(await page.evaluate(() => performance.timeOrigin), initial);
  assert.equal(await page.textContent("#zoomValue"), "10.0×");
  assert(await page.isVisible("#screen"));
  await page.waitForTimeout(500);
  const after = await center();
  assert(Math.abs(before - after) < 0.005, JSON.stringify({ before, after }));
  console.log(path, "keyboard viewport", bounds, "zoom center", before, after);
  assert.deepEqual(errors, []);
  await page.locator("#logout").evaluate((el) => el.click());
  await page.waitForSelector("#password");
  await page.close();
  console.log(path, delay, "ms foreground recovery passed");
}
(async () => {
  const browser = await webkit.launch({
    executablePath: process.env.WEBKIT_PATH,
  });
  try {
    await check(browser, "WS", 5000);
    await check(browser, "RTC", 10000);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
