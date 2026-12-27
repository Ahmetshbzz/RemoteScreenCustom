import test from "node:test";
import assert from "node:assert/strict";
import {RtcRetryPolicy} from "../rtcPolicy.ts";
test("HEVC gets one AVC retry, then one independent RTC retry, then WS", () => {
  const p = new RtcRetryPolicy();
  assert.equal(p.failure({available:true,attemptedHevc:true,codec:"h265"}),"avc-retry");
  assert.equal(p.hevcBlocked,true);
  assert.equal(p.failure({available:true,attemptedHevc:false,codec:"h264"}),"rtc-retry");
  assert.equal(p.failure({available:true,attemptedHevc:false,codec:"h264"}),"websocket");
});
test("unsupported RTC never spends a retry budget", () => {
  const p = new RtcRetryPolicy();
  assert.equal(p.failure({available:false,attemptedHevc:false}),"websocket");
  assert.equal(p.retryUsed,false);
  assert.equal(p.hevcBlocked,false);
});
test("short or interrupted presentations do not renew generic RTC budget", () => {
  const p = new RtcRetryPolicy();
  const fail=()=>p.failure({available:true,attemptedHevc:false,codec:"h264"});
  assert.equal(fail(),"rtc-retry");
  p.start();
  for(let t=0;t<10000;t+=250)p.present(t);
  p.present(100000);
  assert.equal(fail(),"websocket");
  p.start();
  for(let t=0;t<=45000;t+=250)p.present(t);
  assert.equal(fail(),"rtc-retry");
  assert.equal(fail(),"websocket");
});
test("server-declined HEVC remains AVC and uses only normal retry", () => {
  const p = new RtcRetryPolicy();
  assert.equal(p.failure({available:true,attemptedHevc:true,codec:"h264"}),"rtc-retry");
  assert.equal(p.hevcBlocked,false);
  assert.equal(p.failure({available:true,attemptedHevc:true,codec:"h264"}),"websocket");
});
test("RTC-only retry uses a relay when available and still works with STUN alone", () => {
  const policy = new RtcRetryPolicy();
  const servers = [{urls:["turns:relay.example:443?transport=tcp"]}];
  assert.equal(policy.transport(servers,true),"all");
  policy.failure({available:true,attemptedHevc:false});
  assert.equal(policy.transport(servers,true),"relay");
  assert.equal(policy.transport([{urls:"stun:example.test"}],true),"all");
  assert.equal(policy.transport(servers,false),"all");
  assert.equal(policy.failure({available:true,attemptedHevc:false}),"websocket");
  policy.retryDirect();
  assert.equal(policy.transport(servers,true),"all");
});
test("a dropped transport after successful HEVC playback does not blacklist HEVC",()=>{
  const p=new RtcRetryPolicy();
  assert.equal(p.failure({available:true,attemptedHevc:true,codec:"h265",presented:true}),"rtc-retry");
  assert.equal(p.hevcBlocked,false);
  assert.equal(p.failure({available:true,attemptedHevc:true,codec:"h265",presented:false}),"avc-retry");
});

test("network handoff after live video keeps both direct and Anycast relay candidates",()=>{
  const p=new RtcRetryPolicy();
  const servers=[{urls:["turn:example.test:3478?transport=udp"]}];
  assert.equal(p.failure({available:true,attemptedHevc:false,presented:true}),"rtc-retry");
  assert.equal(p.transport(servers,true),"all");
  assert.equal(p.failure({available:true,attemptedHevc:false,presented:false}),"websocket");
});
