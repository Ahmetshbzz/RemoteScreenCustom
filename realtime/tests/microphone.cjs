// Gerçek paneli yalnızca geçici parolalı yerel sunucuda çalıştır.
// Mikrofon, izin ve ses soketi sahtedir. Cihaz sesi okunmaz.
const { webkit } = require("playwright");
const assert = require("node:assert/strict");
const password = require("node:fs").readFileSync(0, "utf8").trim();

(async () => {
  const browser = await webkit.launch({
    executablePath: process.env.WEBKIT_PATH,
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => {
      window.RTCPeerConnection = undefined;
      localStorage.setItem("rs-audio-mic", "on");
      localStorage.setItem("rs-audio-speaker", "on");
      window.unlocks = 0;
      window.calls = window.stops = window.connections = 0;
      window.grant = "prompt";
      window.emit = (type, detail) =>
        window.dispatchEvent(new CustomEvent(type, { detail }));
      Object.defineProperty(navigator, "permissions", {
        value: {
          query: async () => {
            if (grant === "unsupported") throw Error();
            return { state: grant };
          },
        },
      });
      Object.defineProperty(navigator, "mediaDevices", {
        value: {
          getUserMedia: async () => {
            calls++;
            if (grant === "denied")
              throw new DOMException("Denied", "NotAllowedError");
            window.track = {
              stop() {
                stops++;
              },
            };
            return { getTracks: () => [track], getAudioTracks: () => [track] };
          },
        },
      });
      const node = () => ({
        connect() {},
        disconnect() {},
        gain: {},
        port: { postMessage() {} },
      });
      window.AudioContext = class {
        audioWorklet = { addModule: async () => {} };
        async resume() {
          unlocks++;
          return new Promise((resolve) => {
            window.unlock = resolve;
          });
        }
        async close() {}
        constructor() {
          if (window.output) this.resume = async () => {};
        }
        createGain = node;
        createMediaStreamSource = node;
      };
      window.AudioWorkletNode = class {
        constructor() {
          return node();
        }
      };
      const Socket = window.WebSocket;
      window.WebSocket = class extends Socket {
        constructor(url, ...args) {
          if (url.endsWith("/audio")) {
            const output = (window.output = { close() {} });
            setTimeout(() => output.onmessage({ data: "ready" }), 5);
            return output;
          }
          if (!url.endsWith("/mic")) return new Socket(url, ...args);
          connections++;
          const socket = (window.micSocket = {
            close() {
              this.onclose?.();
            },
          });
          setTimeout(() => socket.onmessage?.({ data: "ready" }), 5);
          return socket;
        }
      };
    });
    await page.goto(`http://127.0.0.1:${process.env.RS_TEST_PORT || 8896}/`);
    await page.fill("#password", password);
    await page.locator("form").evaluate((el) => el.requestSubmit());
    await page.waitForFunction(
      () =>
        document.querySelector("#frameWait")?.hidden &&
        document.querySelector("#mic"),
    );
    await page.waitForTimeout(100);
    assert.equal(
      await page.evaluate(() => calls),
      0,
      "restore must not prompt",
    );
    await page.waitForFunction(() => window.output?.onmessage);
    await page.evaluate(() => {
      for (let i = 0; i < 30; i++)
        output.onmessage({ data: new ArrayBuffer(1920) });
    });
    assert.equal(await page.evaluate(() => unlocks), 1);
    await page.evaluate(() => {
      grant = "unsupported";
      emit("remote-ready");
      emit("dictation", { active: true, recent: false });
    });
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => calls), 0);
    assert.equal(await page.locator(".voicePrompt").count(), 0);
    await page.evaluate(() => emit("mic-request", 3));
    await page.locator(".voicePrompt button").first().click();
    await page.evaluate(() => {
      emit("mic-request", 3);
      emit("dictation", { active: true, recent: true });
    });
    await page.waitForTimeout(100);
    assert.equal(await page.locator(".voicePrompt").count(), 0);
    await page.evaluate(() => {
      grant = "granted";
      emit("remote-ready");
      emit("remote-ready");
    });
    await page.waitForFunction(() => connections === 1);
    await page.waitForTimeout(100);
    await page.evaluate(() => micSocket.close());
    await page.waitForFunction(() => connections === 2);
    assert.deepEqual(await page.evaluate(() => [calls, stops]), [1, 0]);
    await page.evaluate(() => {
      micSocket.close();
      emit("remote-disconnect");
    });
    await page.waitForTimeout(800);
    assert.deepEqual(
      await page.evaluate(() => [calls, stops, connections]),
      [1, 1, 2],
    );
    await page.evaluate(() => {
      grant = "denied";
      emit("remote-ready");
    });
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => calls), 1);
    await page.locator("#mic").click();
    await page.waitForFunction(() => calls === 2);
    await page.evaluate(() => {
      emit("remote-ready");
      emit("dictation", { active: true, recent: true });
    });
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => calls), 2);
    assert.equal(await page.locator(".voicePrompt").count(), 0);
    await page.evaluate(() => {
      grant = "granted";
    });
    await page.locator("#mic").click();
    await page.waitForFunction(() => connections === 3);
    await page.evaluate(() => {
      track.onended();
      emit("remote-ready");
    });
    await page.waitForTimeout(600);
    assert.deepEqual(await page.evaluate(() => [calls, stops]), [3, 2]);
    assert.deepEqual(errors, []);
    console.log(
      "PASS microphone permission, dismissal, reconnect and disconnect",
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
