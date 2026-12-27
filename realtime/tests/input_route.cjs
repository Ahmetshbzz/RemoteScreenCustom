// Genuine browser RTC/DataChannel + isolated fake capture (no physical input).
const { chromium }=require("playwright");
const assert=require("node:assert/strict");
const password=require("node:fs").readFileSync(0,"utf8").trim();
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  await page.addInitScript(()=>{
   window.forceWS=true;window.routeMessages=[];
   localStorage.setItem("rs-audio-speaker","off");localStorage.setItem("rs-audio-mic","off");
   const dcState=Object.getOwnPropertyDescriptor(RTCDataChannel.prototype,"readyState");
   Object.defineProperty(RTCDataChannel.prototype,"readyState",{...dcState,get(){return window.forceWS&&this.label==="input"?"connecting":dcState.get.call(this);}});
   for(const [proto,route] of [[WebSocket.prototype,"WS"],[RTCDataChannel.prototype,"DC"]]){
    const send=proto.send;proto.send=function(data){if(typeof data==="string")try{const v=JSON.parse(data);if(v.kind||v.inputBarrier)window.routeMessages.push({route,...v});}catch{};return send.call(this,data);};
   }
   // Delay only the real, server-generated barrier ACK so a new key input can race it.
   const message=Object.getOwnPropertyDescriptor(WebSocket.prototype,"onmessage");
   Object.defineProperty(WebSocket.prototype,"onmessage",{...message,set(handler){
    const target=this;
    return message.set.call(target,handler?function(event){
      try{if(typeof event.data==="string"&&JSON.parse(event.data).inputBarrierAck){setTimeout(()=>handler.call(target,event),320);return;}}catch{}
      return handler.call(target,event);
    }:handler);
   }});
  });
  await page.goto(`http://127.0.0.1:${process.env.RS_TEST_PORT||8896}`);
  await page.fill("#password",password);await page.locator("form").evaluate(el=>el.requestSubmit());
  await page.waitForFunction(()=>document.querySelector("#frameWait").hidden&&document.querySelector("#status").textContent.startsWith("RTC"),{},{timeout:25000});
  const screen=page.locator("#screen");await screen.click();await page.keyboard.press("a");
  await page.waitForFunction(()=>routeMessages.some(v=>v.kind==="text"&&v.text==="a"&&v.route==="WS"));
  await page.evaluate(()=>window.forceWS=false);
  await page.waitForFunction(()=>routeMessages.some(v=>v.inputBarrier));
  await page.keyboard.press("b"); // Must invalidate this outstanding barrier and stay on WS.
  await page.waitForFunction(()=>routeMessages.some(v=>v.kind==="text"&&v.text==="b"&&v.route==="WS"));
  await page.waitForTimeout(380);await page.keyboard.press("c");
  await page.waitForFunction(()=>routeMessages.some(v=>v.kind==="text"&&v.text==="c"&&v.route==="WS"));
  await page.locator("#stats").evaluate(el=>el.click());
  await page.waitForFunction(()=>Array.from(document.querySelectorAll("#numbers>div")).some(row=>row.querySelector("span")?.textContent.trim()==="Giriş"&&row.querySelector("b")?.textContent.startsWith("DataChannel")),{},{timeout:10000});
  await page.keyboard.press("d");await page.waitForFunction(()=>routeMessages.some(v=>v.kind==="text"&&v.text==="d"&&v.route==="DC"));
  const result=await page.evaluate(()=>{
   const texts=routeMessages.filter(v=>v.kind==="text").map(v=>[v.route,v.text]);
   const barriers=routeMessages.filter(v=>v.inputBarrier).map(v=>v.inputBarrier);
   const stats=[...document.querySelectorAll("#numbers>div")].find(row=>row.querySelector("span")?.textContent.includes("RTT WS / DC / ICE"))?.querySelector("b")?.textContent;
   return {texts,barriers,stats};
  });
  assert.deepEqual(result.texts,[["WS","a"],["WS","b"],["WS","c"],["DC","d"]]);
  assert(result.barriers.length>=2);assert.notEqual(result.barriers[0],result.barriers[1]);
  assert.match(result.stats,/\d+(?:\.\d+)? \/ \d+(?:\.\d+)? \/ /);
  console.log("PASS real Chromium: late DC upgrade; raced ACK invalidated, exactly-once ordered letters, actual DC echo RTT");
  await page.locator("#logout").evaluate(el=>el.click());
 }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
