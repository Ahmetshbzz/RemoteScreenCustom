import test from "node:test";
import assert from "node:assert/strict";
import {LatencyTrace,nativeLatency,serverLatency} from "../latencyTrace.ts";
const report={id:1,route:"rtc",inputQueueMs:1.2,pipeWriteMs:.2,frame:{rtpTimestamp:123,pts:234,inputToReadMs:60,readToRtpMs:1,rtpWriteMs:2,captureAgeMs:3,encodeMs:8,skipped:5}};
test("color matched RTP and local browser durations are independent of host clock",()=>{
 const t=new LatencyTrace();assert.equal(t.begin(100),1);
 t.acceptNative({id:1,stage:"posted",elapsedMs:.3},110);
 assert.deepEqual(t.complete(360,{rtpTimestamp:123,receiveTime:308,captureTime:240,presentationTime:350,processingDuration:.004}),{id:1,rtpTimestamp:123});
 t.acceptServer(report,364);const r=t.snapshot();assert.equal(r.server.frame.rtpTimestamp,123);assert.deepEqual(r.browser,{totalMs:260,rtpTimestamp:123,receiveToDisplayMs:52,decodeMs:4,presentWaitMs:10,captureToReceiveMs:68});
 assert.equal(t.complete(370),undefined);assert.equal(t.begin(400),2);t.acceptServer(report,410);assert.equal(t.snapshot().server,undefined);
});
test("stale or unmatched parts stay absent; invalid metrics and identity fields are omitted",()=>{
 const t=new LatencyTrace();t.begin(100);assert.deepEqual(t.complete(200),{id:1});
 t.acceptServer(report,210);assert.equal(t.snapshot().server.frame,undefined);
 t.acceptNative({id:1,stage:"capture",elapsedMs:1},4700);assert.equal(t.snapshot().native.capture,undefined);
 assert.equal(nativeLatency({id:0,stage:"posted",elapsedMs:1}),undefined);
 assert.equal(nativeLatency({id:1,stage:"unknown",elapsedMs:1}),undefined);
 assert.deepEqual(nativeLatency({id:1,stage:"capture",elapsedMs:20,sourceMs:10,coordinate:[0,0]}),{id:1,stage:"capture",elapsedMs:20,sourceMs:10});
 assert.deepEqual(serverLatency({...report,ip:"secret",frame:{...report.frame,coordinate:[1,1]}}),report);
 assert.equal(serverLatency({...report,route:"secret"}),undefined);
});

test("capture timing isolates SCK delivery, mailbox wait and motion work",()=>{
 const t=new LatencyTrace();t.begin(100);
 const capture=nativeLatency({id:1,stage:"capture",elapsedMs:90,sourceMs:5,callbackMs:50,workStartMs:75,motionMs:8,private:"not forwarded"});
 assert.deepEqual(capture,{id:1,stage:"capture",elapsedMs:90,sourceMs:5,callbackMs:50,workStartMs:75,motionMs:8});
 t.acceptNative(capture,200);
 assert.deepEqual(t.rows().filter(row=>row[0].startsWith("SCK")||row[0].startsWith("Native worker")),[["SCK kaynak → callback / callback → worker","45.0 / 25.0 ms"],["Native worker → gözlem / hareket kontrolü","15.0 / 8.0 ms"]]);
 assert.deepEqual(nativeLatency({id:1,stage:"capture",elapsedMs:20,callbackMs:-1,workStartMs:2001,motionMs:Infinity}),{id:1,stage:"capture",elapsedMs:20});
 assert.deepEqual(nativeLatency({id:1,stage:"posted",elapsedMs:20,callbackMs:10,workStartMs:15,motionMs:3}),{id:1,stage:"posted",elapsedMs:20});
});
