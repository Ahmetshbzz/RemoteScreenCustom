import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decodeControlMessage} from '../controlWire.ts';
test("source display and HEVC resolution fallback are independent of negotiated video size",()=>{
  const message={displayPixels:"2048x1280",rtcCodec:"h264",detailFallback:true};
  assert.deepEqual(decodeControlMessage(JSON.stringify(message)),message);
  assert.deepEqual(decodeControlMessage('{"displayPixels":"0x1","detailFallback":"true"}'),{});
});
test('valid control and RTC messages preserve the existing wire contract',()=>{
 const message={rtcOnly:true,ice:[{urls:['stun:example.test'],username:'',credential:''}],answer:{type:'answer',sdp:'v=0'},fieldTap:1,fieldType:1,fieldRect:[.1,.2,.3,.4,1],fields:[[.2,.3,.4,.5,0]],stats:{hw:1,idle:false,seq:42},pong:23.5};
 const result=decodeControlMessage(JSON.stringify(message));
 assert.deepEqual(result,{...message,stats:{hw:true,idle:false,seq:42}});
});
test('malformed, incomplete and unexpected control values never masquerade as valid types',()=>{
 assert.equal(decodeControlMessage('{'),null);assert.equal(decodeControlMessage('[]'),null);assert.equal(decodeControlMessage(null),null);
 assert.deepEqual(decodeControlMessage(JSON.stringify({fieldRect:[1,2],ice:{},answer:{type:'offer',sdp:'invalid'},error:5,stats:{seq:'bad'},pong:'bad',fields:[[1,2,3,4,0],[1,2]]})),{fields:[[1,2,3,4,0]],stats:{}});
});

test("route barrier wire accepts only integer IDs and explicit capability",()=>{
 assert.deepEqual(decodeControlMessage('{"inputFenceSupported":true,"inputBarrierAck":42}'),{inputFenceSupported:true,inputBarrierAck:42});
 assert.deepEqual(decodeControlMessage('{"inputFenceSupported":"yes","inputBarrierAck":-1}'),{});
 assert.deepEqual(decodeControlMessage('{"inputBarrierAck":1.5}'),{});
});
test("trickled candidates must have a bounded ICE candidate line",()=>{
  const candidate="candidate:1 1 udp 1 192.0.2.1 5000 typ host";
  assert.deepEqual(decodeControlMessage(JSON.stringify({candidate})),{candidate});
  for(const bad of [false,"",{},"candidate:"+"a".repeat(2048),"invalid"])
    assert.deepEqual(decodeControlMessage(JSON.stringify({candidate:bad})),{});
});

test("only complete, bounded edit acknowledgments enter the keyboard buffer",()=>{
  const ok = {editAck:17,accepted:false};
  const pending = {...ok,canFinishDelete:true};
  assert.deepEqual(decodeControlMessage(JSON.stringify(pending)),pending);
  assert.deepEqual(decodeControlMessage(JSON.stringify({...pending,accepted:true})),{editAck:17,accepted:true});
  assert.deepEqual(decodeControlMessage(JSON.stringify({...ok,canFinishDelete:1})),ok);
  assert.deepEqual(decodeControlMessage(JSON.stringify(ok)),ok);
  for(const editAck of [0,1.1,-3,2147483648,"2",null]){
    assert.deepEqual(decodeControlMessage(JSON.stringify({editAck,accepted:true})),{});
  }
  assert.deepEqual(decodeControlMessage('{"editAck":2,"accepted":1}'),{});
  assert.deepEqual(decodeControlMessage('{"editAckSupported":true}'),{editAckSupported:true});
});

test("paste receipts are bounded, recognized, and never expose native field text",()=>{
  for(const receipt of ["verified","unavailable","mismatch"]){
    assert.deepEqual(decodeControlMessage(JSON.stringify({pasteAck:37,receipt,text:"private"})),{pasteAck:37,receipt});
  }
  for(const pasteAck of [0,1.1,-3,2147483648,"2",null]){
    assert.deepEqual(decodeControlMessage(JSON.stringify({pasteAck,receipt:"verified"})),{});
  }
  assert.deepEqual(decodeControlMessage('{"pasteAck":1,"receipt":true,"pasteAckSupported":1}'),{});
  assert.deepEqual(decodeControlMessage('{"pasteAck":1,"receipt":"ok"}'),{});
  assert.deepEqual(decodeControlMessage('{"pasteAckSupported":true}'),{pasteAckSupported:true});
});

test("asset announcements accept exactly two build digests",()=>{
  const versions=["v="+"a".repeat(64),"v="+"4".repeat(64)];
  assert.deepEqual(decodeControlMessage(JSON.stringify({panelAssets:versions})),{panelAssets:versions});
  for(const panelAssets of ["1",versions.slice(0,1),[...versions,1],["new",versions[1]],["",[]],null]){
    assert.deepEqual(decodeControlMessage(JSON.stringify({panelAssets})),{});
  }
});

test("board acknowledgments require a correlated id and verified insertions require a revision",()=>{
  const decode = data=>decodeControlMessage(JSON.stringify(data));
  const valid = {boardAck:19,verified:true,revision:32};
  assert.deepEqual(decode({...valid,text:"ignored"}),valid);
  assert.deepEqual(decode({boardAck:19,verified:false}),{boardAck:19,verified:false});
  for(const overrides of [{boardAck:0},{boardAck:true},{verified:"yes"},{revision:1.1},{revision:null}])
    assert.deepEqual(decode({...valid,...overrides}),{});
  assert.deepEqual(decode({boardPasteSupported:true}),{boardPasteSupported:true});
});
