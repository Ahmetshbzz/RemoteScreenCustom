import test from "node:test";
import assert from "node:assert/strict";
import {DecoderPolicy} from "../decoderPolicy.js";
test("hardware is preferred in actual configure; rejected preference falls back once",()=>{
  const p=new DecoderPolicy(),calls=[];
  const decoder={configure(c){calls.push(c);if(c.hardwareAcceleration)throw new Error("unsupported");}};
  assert.equal(p.configure(decoder,"avc1.42E01E"),false);
  assert.deepEqual(calls.map(c=>c.hardwareAcceleration),["prefer-hardware",undefined]);
  calls.length=0;
  assert.equal(p.configure(decoder,"avc1.42E01E"),false);
  assert.equal(calls.length,1);
});
test("asynchronous decoder failure retries same codec only once; HEVC unaffected",()=>{
  const p=new DecoderPolicy(),calls=[];
  const decoder={configure(c){calls.push(c);}};
  assert.equal(p.configure(decoder,"avc1.42E01E"),true);
  assert.equal(p.retryWithoutHardware("avc1.42E01E"),true);
  assert.equal(p.retryWithoutHardware("avc1.42E01E"),false);
  assert.equal(p.configure(decoder,"avc1.42E01E"),false);
  assert.equal(p.configure(decoder,"hev1.1.6.L153.B0"),true);
  assert.deepEqual(calls.map(c=>c.hardwareAcceleration),["prefer-hardware",undefined,"prefer-hardware"]);
});
