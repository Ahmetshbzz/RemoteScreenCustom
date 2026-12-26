import test from "node:test";
import assert from "node:assert/strict";
import { AdaptiveQuality, RelativeDelay, nominalMbps, positiveDelta } from "../adaptive.ts";
const good={fresh:true,rtt:65,fps:60,sourceFps:60,idle:false,lossRatio:0,lost:0,drops:0};
function feed(q,s,n,start=0) {
  const commands=[];
  for(let i=1;i<=n;i++){const c=q.observe(s,start+i*1000);if(c)commands.push(c);}
  return commands;
}
test("stable high-latency cellular link does not continuously reduce quality",()=>{
  const q=new AdaptiveQuality();
  assert.deepEqual(feed(q,{...good,rtt:260},40),[]);
  assert.equal(q.level,5);assert.equal(q.budget,100);
});
test("queue growth, actual losses and relative RTT reduce bandwidth before resolution",()=>{
  const q=new AdaptiveQuality();q.observe(good,0);
  const c=feed(q,{...good,rtt:320,queueMs:340,lost:20,lossRatio:.08},18);
  assert.equal(c[0].budget,85);
  assert(c.some(x=>x.level===4));
  let level=5,budget=100;
  for(const cmd of c){
    const old=nominalMbps[level]*budget;
    level=cmd.level??level;budget=cmd.budget??budget;
    assert(nominalMbps[level]*budget<=old+1e-8);
  }
});
test("healthy 4 FPS screen slowly restores budget/quality; paused or stale samples do not",()=>{
  const q=new AdaptiveQuality();q.level=3;q.budget=55;
  assert.deepEqual(feed(q,{...good,fresh:false},20),[]);
  assert.deepEqual(feed(q,{...good,fps:0,idle:true},20,20000),[]);
  const events=feed(q,{...good,idle:true,fps:4,sourceFps:4},100,40000);
  assert(events.some(x=>x.budget===65));
  assert(events.some(x=>x.level===4));
  assert(q.level>=4);
});
test("relative arrival lag ignores clock offset, measures FIFO backlog and resets on resume",()=>{
  const d=new RelativeDelay();
  assert.equal(d.observe(200000,12345),0);
  assert.equal(d.observe(200020,12365),0);
  assert.equal(d.observe(200420,12465),300);
  d.reset();
  assert.equal(d.observe(400000,13000),0);
  assert.equal(positiveDelta(1,100),undefined);
  assert.equal(positiveDelta(105,100),5);
});
test("persistent high but stable changed route relearns its RTT floor",()=>{
  const q=new AdaptiveQuality();q.observe(good,0);
  feed(q,{...good,rtt:350},20);
  assert.equal(q.bad,0);
  feed(q,{...good,rtt:350},60,20000);
  assert.equal(q.level,5);assert.equal(q.budget,100);
});

test("normal idle RTC frame dwell is not network congestion",()=>{
  const q=new AdaptiveQuality();
  assert.deepEqual(feed(q,{...good,idle:true,sourceFps:4,fps:4,jitterMs:250},15),[]);
  assert(feed(q,{...good,idle:true,sourceFps:4,fps:4,jitterMs:600},6,15000).some(c=>c.budget<100));
});
test("motion with both jitter and presentation loss lowers budget before resolution",()=>{
  const delayed={...good,jitterMs:120,fps:35};
  const q=new AdaptiveQuality();
  assert.deepEqual(feed(q,delayed,2),[{budget:85}]);
  assert.equal(q.level,5);
  for(const sample of [{...delayed,idle:true},{...delayed,fps:60},{...delayed,jitterMs:25}])
    assert.deepEqual(feed(new AdaptiveQuality(),sample,10),[]);
});

test("zoomed reading restores native resolution after healthy samples, not during loss",()=>{
  const q=new AdaptiveQuality();
  q.level=4;
  const reading={...good,idle:true,fps:4,sourceFps:4,zoomed:true};
  feed(q,{...reading,lost:10,lossRatio:.1},2);
  assert.equal(q.level,4);
  feed(q,reading,3,2000);
  assert.equal(q.level,4);
  const before=nominalMbps[4]*q.budget;
  feed(q,reading,3,5000);
  assert.equal(q.level,5);
  assert.ok(nominalMbps[5]*q.budget<=before);
});
test("pinching during recovery cannot bypass the automatic zoom bitrate guard",()=>{
  const q=new AdaptiveQuality();
  q.level=4;q.budget=55;
  q.good=3;
  assert.equal(q.sharp(3100),null);
  assert.equal(q.level,4);
  q.budget=90;
  assert.equal(q.sharp(3200)?.level,5);
});
test("a clean Wi-Fi to cellular RTT step preserves text resolution and bitrate",()=>{
  const q=new AdaptiveQuality();
  q.observe(good,0);
  for(const [i,rtt] of [245,258,236,247,244,240].entries())
    assert.equal(q.observe({...good,rtt},(i+1)*1000),null);
  assert.equal(q.rttFloor,240);
  assert.equal(q.budget,100);
  assert.equal(q.level,5);
  assert.deepEqual(feed(q,{...good,rtt:245,drops:8},2,6000),[{budget:85}]);
});
test("slowly growing RTT cannot be relearned as a stable cellular route",()=>{
  const q=new AdaptiveQuality();
  q.observe(good,0);
  for(let i=1;i<=12;i++)q.observe({...good,rtt:155+i*15},i*1000);
  assert.equal(q.rttFloor,65);
  assert.ok(q.budget<100);
});
