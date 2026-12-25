// Real browser audio graph; gain is forced to zero and only synthetic PCM enters.
const { webkit, chromium } = require("playwright");
const assert = require("node:assert/strict");
const password = require("node:fs").readFileSync(0, "utf8").trim();
const engine = process.env.ENGINE === "chromium" ? chromium : webkit;
(async () => {
  const browser = await engine.launch({
    executablePath:engine===chromium?process.env.CHROMIUM_PATH:process.env.WEBKIT_PATH
  });
  try {
    const page = await browser.newPage({viewport:{width:390,height:844}});
    const errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    await page.addInitScript(()=>{
      window.RTCPeerConnection=undefined;
      localStorage.setItem("rs-audio-speaker","on");
      localStorage.setItem("rs-audio-mic","off");
      window.powerEvents=[];
      const Context=window.AudioContext;
      window.AudioContext=class extends Context {
        async suspend(){await super.suspend();powerEvents.push("suspend:"+this.state);}
        async resume(){await super.resume();powerEvents.push("resume:"+this.state);}
      };
      const connect=window.AudioWorkletNode.prototype.connect;
      window.AudioWorkletNode.prototype.connect=function(destination,...args){
        // No sound leaves the browser during this regression.
        if(destination===this.context.destination){
          const mute=this.context.createGain();
          mute.gain.value=0;
          mute.connect(destination);
          return connect.call(this,mute,...args);
        }
        return connect.call(this,destination,...args);
      };
    });
    await page.goto(`http://127.0.0.1:${process.env.RS_TEST_PORT || 8896}/`);
    await page.fill("#password",password);
    await page.locator("form").evaluate(el=>el.requestSubmit());
    await page.waitForFunction(()=>document.querySelector("#frameWait")?.hidden);
    // A real click on the speaker control grants browser audio activation
    // even when a programmatic start from remote-ready is initially blocked.
    await page.waitForFunction(()=>document.querySelector("#speaker")?.getAttribute("aria-label")==="Mac sesini kapat");
    await page.click("#speaker");
    await page.waitForFunction(()=>document.querySelector("#speaker")?.getAttribute("aria-label")==="Mac sesini aç");
    await page.click("#speaker");
    try {
      await page.waitForFunction(()=>{
        const i=powerEvents.indexOf("suspend:suspended");
        return i>=0 && powerEvents.slice(i+1).includes("resume:running");
      },{},{timeout:15000});
    } catch (error) {
      console.error("SPEAKER_DIAGNOSTIC",engine.name(),errors,await page.evaluate(()=>({
        powerEvents,status:document.querySelector("#status")?.textContent,
        speaker:document.querySelector("#speaker")?.getAttribute("aria-label"),
        frameReady:document.querySelector("#frameWait")?.hidden,
      })));
      throw error;
    }
    assert.deepEqual(errors,[]);
    const transitions = await page.evaluate(()=>powerEvents);
    console.log("PASS",engine.name(),"real muted AudioWorklet context lifecycle:",transitions.join(" → "));
    await page.locator("#logout").evaluate(el=>el.click());
  } finally {await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
