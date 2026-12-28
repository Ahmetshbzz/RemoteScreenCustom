import test from "node:test";
import assert from "node:assert/strict";
import {InputRouteFence,InputEcho,icePath,selectedIcePair,probeId} from "../inputRoute.ts";
test("ordered WS barrier can switch only after unmodified acknowledged prefix",()=>{
 const fence=new InputRouteFence();
 const first=fence.begin(0);assert.equal(first,1);assert.equal(fence.begin(50),undefined);
 fence.cancel(); // A subsequent WS command or suspension invalidates the ACK, not the command.
 const second=fence.begin(60);assert.equal(second,2);
 assert.equal(fence.acknowledge(first,70),false);assert.equal(fence.acknowledge(second,80),true);
 assert.equal(fence.acknowledge(second,81),false);
 const third=fence.begin(100);assert.equal(fence.acknowledge(third,851),false);
 const fourth=fence.begin(860);fence.cancel();assert.equal(fence.acknowledge(fourth,865),false);
 const fifth=fence.begin(900);const sixth=fence.begin(1651);
 assert.equal(fence.acknowledge(fifth,1652),false);assert.equal(fence.acknowledge(sixth,1653),true);
});
test("DC echo is matching, bounded, and expires rather than showing stale RTT",()=>{
 const echo=new InputEcho();assert.equal(echo.begin(10),1);assert.equal(echo.begin(100),undefined);
 assert.equal(echo.receive('{"inputPong":2}',110),false);assert.equal(echo.receive('{"inputPong":"1"}',111),false);
 assert.equal(echo.receive('{"inputPong":1}',130),true);assert.equal(echo.value(200),120);
 assert.equal(echo.value(3631),undefined);assert.equal(echo.begin(3640),2);
 echo.reset();assert.equal(echo.receive('{"inputPong":2}',3650),false);assert.equal(echo.value(3651),undefined);
 assert.equal(echo.begin(3660),3);assert.equal(echo.receive('{"inputPong":3}',6661),false);
 for(const n of [0,-1,1.5,2147483648,"1",null])assert.equal(probeId(n),false);
});
test("ICE selection prefers actual transport and only exposes candidate enums",()=>{
 const pair={id:"p",type:"candidate-pair",state:"succeeded",nominated:true,transportId:"t",localCandidateId:"l",remoteCandidateId:"r"};
 const old={...pair,id:"old"},other={...pair,id:"other",transportId:"x"};
 const report=new Map([["p",pair],["old",old],["other",other],["t",{id:"t",type:"transport",selectedCandidatePairId:"p"}]]);
 assert.equal(selectedIcePair(report,"t"),pair);assert.equal(selectedIcePair(new Map([["p",pair],["old",old]]),"t"),undefined);
 assert.equal(icePath({candidateType:"srflx",protocol:"udp",address:"SECRET",url:"SECRET"},{candidateType:"relay",protocol:"udp",relayProtocol:"tls",username:"SECRET"}),"srflx/udp ↔ relay/udp (TURN tls)");
 assert.equal(icePath({type:"unexpected-secret",protocol:"SECRET"},{type:"host",protocol:"udp"}),"—/— ↔ host/udp");
});

test("RTT summary prefers the live video route and labels alternate clocks",async()=>{
 const {roundTrip}=await import("../inputRoute.ts");
 assert.deepEqual(roundTrip(200,80,60),{source:"ICE",ms:200});
 assert.deepEqual(roundTrip(undefined,120,60),{source:"DC",ms:120});
 assert.deepEqual(roundTrip(NaN,-1,90),{source:"WS",ms:90});
 assert.deepEqual(roundTrip(0,42,80),{source:"ICE",ms:0});
 assert.equal(roundTrip(undefined,Infinity,undefined),undefined);
});

test("choose the faster input path without waiting for probes or reacting to small jitter",async()=>{
 const {preferInputChannel}=await import("../inputRoute.ts");
 assert.equal(preferInputChannel(42,160),false);
 assert.equal(preferInputChannel(160,42),true);
 assert.equal(preferInputChannel(42,55),true);
 assert.equal(preferInputChannel(undefined,55),true);
 assert.equal(preferInputChannel(42,undefined),true);
});
