// Use the isolated loopback test instance. Clipboard and text are synthetic.
const { webkit } = require("playwright");
const assert = require("node:assert/strict");
const password = require("node:fs").readFileSync(0, "utf8").trim();
const sample = "Türkçe İı şçğ\n✅";
(async () => {
  const browser = await webkit.launch({
    executablePath: process.env.WEBKIT_PATH,
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    const errors = [],
      posts = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/api/clipboard", (route) => {
      posts.push(route.request().postDataJSON());
      return route.fulfill({ json: { revision: posts.length, text: sample } });
    });
    await page.addInitScript((text) => {
      window.RTCPeerConnection = undefined;
      const configure = VideoDecoder.prototype.configure;
      VideoDecoder.isConfigSupported = async () => ({ supported: true });
      VideoDecoder.prototype.configure = function (config) {
        if (config.codec.startsWith("hev")) {
          window.rejected = true;
          throw new Error("Unsupported codec");
        }
        if (window.rejected) window.recovered = true;
        return configure.call(this, config);
      };
      Object.defineProperty(navigator, "clipboard", {
        value: {
          readText: async () => {
            if (window.deny) throw Error();
            return text;
          },
          write: async ([item]) => {
            window.copied = await (await item.getType("text/plain")).text();
          },
        },
      });
      Object.defineProperty(navigator, "permissions", {
        value: { query: async () => ({ state: "granted" }) },
      });
    }, sample);
    await page.goto("http://127.0.0.1:"+(process.env.RS_TEST_PORT||8896)+"/");
    await page.fill("#password", password);
    const click = (selector) =>
      page.locator(selector).evaluate((el) => el.click());
    await page.locator("form").evaluate((el) => el.requestSubmit());
    await click("#stats");
    await page.waitForFunction(
      () =>
        window.recovered &&
        document.querySelector("#frameWait")?.hidden &&
        document
          .querySelector("#metrics .subtitle")
          ?.textContent.includes("H.264"),
    );
    await click("#dismiss");
    console.log("PASS HEVC decoder rejection recovers to live AVC");
    await click("#keyboard");
    await click("#pastePhone");
    await page.waitForSelector(".clipNotice");
    assert.deepEqual(posts[0], { operation: "paste", text: sample });
    await click("#hideKeyboard");
    await click("#settings");
    await click(".settings .shortcuts button:nth-child(2)");
    await page.waitForFunction(() => window.copied);
    assert.equal(await page.evaluate(() => window.copied), sample);
    assert.equal(posts[1].operation, "selection");
    await page.evaluate(() => {
      window.deny = true;
    });
    await page.getByRole("button",{name:"Mac’e yapıştır",exact:true}).click();
    await page.waitForSelector(".manualPaste textarea");
    await page.evaluate((value) => {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      event.clipboardData = { getData: () => value };
      document.querySelector(".manualPaste textarea").dispatchEvent(event);
    }, sample);
    await page.waitForSelector(".settings", { state: "hidden" });
    assert.deepEqual(posts[2], { operation: "paste", text: sample });
    await page.evaluate(() => {
      window.copied = null;
      window.dispatchEvent(
        new CustomEvent("clipboard-change", {
          detail: { clipboard: 4, available: true },
        }),
      );
    });
    await page.waitForFunction(() => window.copied);
    assert.deepEqual(posts[3], { operation: "copy", revision: 4 });
    assert.deepEqual(errors, []);
    console.log(
      "PASS keyboard paste, selection, denied read fallback and granted clipboard sync",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.stack.slice(0, 450));
  process.exitCode = 1;
});
