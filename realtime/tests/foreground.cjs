// Run against an isolated loopback instance with Playwright installed.
// Pass its temporary test password through stdin. Never target a live session.
const { webkit } = require("playwright");
const assert = require("node:assert/strict");
const password = require("node:fs").readFileSync(0, "utf8").trim();
async function check(browser, path, delay) {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 }, hasTouch: true,
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript((transport) => {
    Object.defineProperty(navigator, "maxTouchPoints", { value: 5 });
    if (transport === "WS") window.RTCPeerConnection = undefined;
  }, path);
  await page.goto("http://127.0.0.1:8896/");
  await page.fill("#password", password);
  await page.locator("form").evaluate((el) => el.requestSubmit());
  const waitForFrame = () => page.waitForFunction((transport) =>
    document.querySelector("#status")?.textContent.startsWith(transport) &&
    document.querySelector("#frameWait")?.hidden, path);
  await waitForFrame();
  await page.locator("#zoom").evaluate((el) => el.click());
  const visibility = (hidden) => page.evaluate((value) => {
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
  assert.equal(await page.textContent("#zoomValue"), "2.0×");
  assert(await page.isVisible("#screen"));
  assert.deepEqual(errors, []);
  await page.locator("#logout").evaluate((el) => el.click());
  await page.waitForSelector("#password");
  await page.close();
  console.log(path, delay, "ms foreground recovery passed");
}
(async () => {
  const browser = await webkit.launch({ executablePath: process.env.WEBKIT_PATH });
  try {
    await check(browser, "WS", 5000);
    await check(browser, "RTC", 10000);
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
