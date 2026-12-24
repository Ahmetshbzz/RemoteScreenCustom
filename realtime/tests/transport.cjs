// The isolated harness supplies fake capture/speaker/receiver helpers.
// No input or audio is sent to/from the physical desktop or microphone.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const password = require("node:fs").readFileSync(0, "utf8").trim();
(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const page = await browser.newPage();
    const origin = `http://127.0.0.1:${process.env.RS_TEST_PORT || 8896}`;
    await page.route("**/panel.js", route => route.abort());
    await page.goto(origin);
    const login = await page.request.post(origin + "/api/login", {
      headers: {origin, "x-remote-intent":"1"},
      data:{password,remember:false},
    });
    assert.equal(login.status(), 200);
    const result = await page.evaluate(async () => {
      function socket(path) {
        const ws = new WebSocket(location.origin.replace("http","ws") + path);
        ws.binaryType = "arraybuffer";
        const messages = [];
        ws.onmessage = ({ data }) => messages.push(typeof data === "string" ? data : new Uint8Array(data));
        const wait = async (predicate) => {
          const until = performance.now() + 5000;
          while (performance.now() < until) {
            const index = messages.findIndex(predicate);
            if (index >= 0) return messages.splice(index,1)[0];
            await new Promise(resolve => setTimeout(resolve,10));
          }
          throw Error("missing message on " + path + "; state " + ws.readyState);
        };
        return {ws, wait};
      }
      const json = (v, key) => {
        if(typeof v !== "string") return false;
        try {return JSON.parse(v)[key] != null;} catch {return false;}
      };
      const control = socket("/control");
      await control.wait(v=>json(v,"ice"));
      await control.wait(v=>json(v,"permissionPending"));
      control.ws.send("{");
      await control.wait(v=>json(v,"inputRejected"));
      control.ws.send(JSON.stringify({kind:"dragEnd",x:2,y:0}));
      await control.wait(v=>json(v,"inputRejected"));
      control.ws.send(JSON.stringify({kind:"text",text:"fixture-reject"}));
      await control.wait(v=>json(v,"inputRejected"));
      control.ws.send(JSON.stringify({kind:"text",text:"fixture-accept"}));
      control.ws.send(JSON.stringify({ping:12345}));
      await control.wait(v=>json(v,"pong") && JSON.parse(v).pong===12345);
      const speaker = socket("/audio");
      await speaker.wait(v=>v==="ready");
      const first=await speaker.wait(v=>v instanceof Uint8Array);
      await speaker.wait(v=>v==="quiet");
      const wake=await speaker.wait(v=>v instanceof Uint8Array && v[0]===2);
      const mic = socket("/mic");
      await mic.wait(v=>v==="ready");
      const pcm=new Uint8Array(960).fill(17);
      mic.ws.send(pcm);
      await new Promise(resolve=>setTimeout(resolve,120));
      mic.ws.close(); speaker.ws.close();
      control.ws.send(JSON.stringify({kind:"text",text:"fixture-permission-loss"}));
      const error=JSON.parse(await control.wait(v=>json(v,"error"))).error;
      const response=await fetch("/api/status");
      return {firstByte:first[0],wakeByte:wake[0],packetBytes:wake.length,
              error,session:response.status};
    });
    assert.deepEqual([result.firstByte,result.wakeByte,result.packetBytes,result.session],[1,2,1920,200]);
    assert.match(result.error,/izni eksik/);
    console.log("PASS real signed-in WS: invalid input retained session, speaker quiet/first PCM, microphone write, permission exit clearly reported");
  } finally { await browser.close(); }
})().catch(err=>{console.error(err);process.exitCode=1;});
