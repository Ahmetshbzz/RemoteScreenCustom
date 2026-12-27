// The isolated helper changes a synthetic solid frame upon an actual panel tap.
// Measure the app's own tap-to-color presentation probe, not physical photons.
const {chromium}=require("playwright");
const assert=require("node:assert/strict");
const password=require("node:fs").readFileSync(0,"utf8").trim();
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
 try{
  for(const rtc of [true,false]){
   const page=await browser.newPage({viewport:{width:390,height:844}});
   try{
    await page.addInitScript(rtc=>{
      if(!rtc)window.RTCPeerConnection=undefined;
      localStorage.setItem("rs-audio-speaker","off");localStorage.setItem("rs-audio-mic","off");
    },rtc);
    const origin=`http://127.0.0.1:${process.env.RS_TEST_PORT||8896}`;
    await page.goto(origin);
    await page.fill("#password",password);
    await page.locator("form").evaluate(el=>el.requestSubmit());
    await page.waitForFunction(rtc=>document.querySelector("#frameWait").hidden&&
      document.querySelector("#status").textContent.startsWith(rtc?"RTC":"WS"),rtc,{timeout:25000});
    const results=[];
    for(let i=0;i<5;i++){
      await page.click("#stats");
      await page.click("#probe");
      const bbox=await page.locator("#screen").boundingBox();
      await page.locator("#screen").click({position:{x:bbox.width/2,y:bbox.height/2}});
      await page.waitForFunction(()=>document.querySelector("#feedback")?.textContent.includes("Renk değişimi algılandı"),{},{timeout:3500});
      // Performance rows publish at 1 Hz; wait for this probe's value rather
      // than accidentally reading the preceding sample's row.
      await page.waitForTimeout(1200);
      await page.click("#stats");
      const value=await page.evaluate(()=>{
        const row=[...document.querySelectorAll("#numbers>div")].find(d=>d.querySelector("span")?.textContent.includes("Tık → renk"));
        return parseFloat(row.querySelector("b").textContent);
      });
      await page.click("#dismiss");
      assert(value>0&&value<2000);results.push(value);
      // Wait until the old feedback timer cannot be mistaken for a new probe.
      await page.waitForTimeout(320);
    }
    const sorted=[...results].sort((a,b)=>a-b);
    console.log("LATENCY",rtc?"RTC":"WS",JSON.stringify({samples:results,median_ms:sorted[2],max_ms:sorted.at(-1)}));
    await page.locator("#logout").evaluate(el=>el.click());
   }finally{await page.close();}
  }
 }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
