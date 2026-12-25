import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { transformSync } from "esbuild";
import { readFileSync } from "node:fs";
import { speakerPower } from "../audio/speakerPower.ts";

const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(rate = 48000) {
  let Processor;
  const messages = [], output = [];
  vm.runInNewContext(transformSync(readFileSync(new URL("../audio/listen.ts", import.meta.url), "utf8"),{loader:"ts"}).code, {
    AudioWorkletProcessor: class { port = { postMessage: value => messages.push(value) }; },
    ArrayBuffer,
    sampleRate: rate,
    registerProcessor: (name, value) => { assert.equal(name, "listen"); Processor = value; },
  });
  const listener = new Processor();
  const send = (data) => listener.port.onmessage({data});
  const run = (quanta) => {
    for (let i=0; i<quanta; i++) {
      const out = new Float32Array(128);
      assert.equal(listener.process([], [[out]]), true);
      output.push(...out);
    }
  };
  return { listener, messages, output, send, run };
}
const pcm = value => new Int16Array(960).fill(value).buffer;

test("real PCM worklet drains queued audio before sleeping and wakes without discarding first sample", () => {
  const f = fixture();
  f.send(pcm(8192)); f.send(pcm(16384)); f.send({quiet:1});
  f.run(16);
  assert(f.output.slice(0,960).every(v=>v===.25));
  assert(f.output.slice(960,1920).every(v=>v===.5));
  assert.equal(f.messages.length, 1);
  assert.equal(f.messages[0].drained, 1);
  f.send({wake:2});
  const before = f.output.length;
  for(let i=0;i<3;i++) f.send(pcm(24576));
  f.run(1);
  assert(f.output.slice(before).every(v=>v===.75));
  assert.equal(f.messages.length, 1);
});
test("sample-rate conversion retains speech at 44.1 kHz", () => {
  const f = fixture(44100);
  f.send(pcm(16384)); f.send({quiet:1});
  f.run(8);
  assert(f.output.slice(0,880).every(v=>v===.5));
  assert.equal(f.messages.length, 1);
});
test("async suspend/resume ordering keeps queued speech and ignores stale completion", async () => {
  const events=[];
  let resolveSuspend;
  const context = {
    state:"running",
    suspend() { events.push("suspend"); return new Promise(resolve => {resolveSuspend=()=>{this.state="suspended";resolve();};}); },
    resume() { events.push("resume"); this.state="running"; return Promise.resolve(); },
  };
  const power = speakerPower(context, {postMessage(value){events.push(value);}}, ()=>true);
  power.silence(); power.silence();
  assert.deepEqual(events,[{quiet:1}]);
  power.drained({drained:1});
  const speech=pcm(8192);
  power.packet(speech);
  assert.deepEqual(events,[{quiet:1},"suspend",{wake:2},speech]);
  resolveSuspend(); await tick();
  assert.equal(context.state,"running");
  assert.equal(events.at(-1),"resume");
  power.drained({drained:1});
  assert.equal(events.filter(x=>x==="suspend").length,1);
});
test("idle speaker stays asleep on quiet heartbeats and unrelated taps", async () => {
  let suspended=0, resumed=0;
  let live=true;
  const context={state:"running",async suspend(){suspended++;this.state="suspended";},
    async resume(){resumed++;this.state="running";}};
  const power=speakerPower(context,{postMessage(){}},()=>live);
  power.silence(); power.drained({drained:1});
  await tick();
  power.silence(); power.resume({type:"pointerdown"});
  assert.deepEqual([suspended,resumed],[1,0]);
  power.packet(pcm(1)); await tick();
  assert.deepEqual([suspended,resumed],[1,1]);
  live=false;
  power.silence(); power.drained({drained:3}); power.packet(pcm(1));
  assert.deepEqual([suspended,resumed],[1,1]);
});
test("first Safari gesture can unlock audio even while the initial signal is quiet", async () => {
  let resumed=0, suspended=0;
  const context={state:"suspended",async resume(){resumed++;this.state="running";},
    async suspend(){suspended++;this.state="suspended";}};
  const power=speakerPower(context,{postMessage(){}},()=>true);
  power.silence();
  power.resume({type:"pointerdown"});
  await tick();
  assert.equal(resumed,1);
  power.drained({drained:1});
  await tick();
  power.resume({type:"pointerdown"});
  assert.deepEqual([resumed,suspended],[1,1]);
});
