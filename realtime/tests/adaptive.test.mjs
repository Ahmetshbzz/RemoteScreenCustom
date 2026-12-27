import test from "node:test";
import assert from "node:assert/strict";
import { AdaptiveQuality, IdlePresentation, RelativeDelay, nominalMbps, positiveDelta } from "../adaptive.ts";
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

test("after six seconds of loss, quiet reading restores Retina in 12 healthy samples",()=>{
  for (const sourceFps of [2,4,6,10]) {
    const q=new AdaptiveQuality();
    feed(q,{...good,rtt:245,fps:29,lost:6,lossRatio:.07,jitterMs:175},6);
    assert.equal(q.level,4);
    assert.equal(q.budget,70);
    const idle={...good,rtt:145,idle:true,fps:sourceFps,sourceFps,jitterMs:60};
    const changes=feed(q,idle,12,6000);
    assert.deepEqual(changes,[{budget:80},{budget:90},{level:5,budget:47}]);
    assert.ok(nominalMbps[5]*q.budget<=nominalMbps[4]*90);
    feed(q,idle,24,18000);
    assert.equal(q.budget,100);
  }
});
test("a stale sample, isolated drop or partially frozen idle video breaks fast recovery",()=>{
  const idle={...good,idle:true,sourceFps:4,fps:4};
  for (const bad of [{fresh:false},{fps:1},{lost:1},{drops:1},{sourceFps:0}]) {
    const q=new AdaptiveQuality();
    q.level=4;q.budget=90;
    feed(q,idle,3);
    q.observe({...idle,...bad},4000);
    assert.deepEqual(feed(q,idle,3,4000),[]);
    assert.equal(q.level,4);
    assert.equal(q.observe(idle,8000)?.level,5);
  }
  const q=new AdaptiveQuality();
  q.level=4;q.budget=90;
  assert.deepEqual(feed(q,{...idle,lost:1},24),[]);
});

test("idle frame boundaries average out, sustained deficits and stalls remain visible",()=>{
  const observed=new IdlePresentation();
  assert.equal(observed.observe(true,3,4,1),3);
  assert.equal(observed.observe(true,5,4,1),4);
  assert.equal(observed.observe(true,3,4,1),4);
  assert.equal(observed.observe(true,3,4,1),3);
  assert.equal(observed.observe(true,0,4,1),0);
  assert.equal(observed.observe(true,3,2,1),3);
  assert.equal(observed.observe(true,1,2,1),2);
  assert.equal(observed.observe(false,3,2,1),3);
  assert.equal(observed.observe(true,1,2,1),1);
  assert.equal(observed.observe(true,35,60,1),35);
  assert.equal(observed.observe(true,4,4,1),4);
  observed.reset();
  assert.equal(observed.observe(true,3,4,1),3);
});

test("ICE and DC offsets do not masquerade as a growing video queue",()=>{
  const q=new AdaptiveQuality();
  q.observe({...good,rttSource:"ICE",rtt:20},0);
  for (let i=1;i<=12;i++) {
    const dc=i%2===1;
    assert.equal(q.observe({...good,rttSource:dc?"DC":"ICE",rtt:dc?210:20},i*1000),null);
    assert.equal(q.bad,0);
    assert.equal(q.rttFloor,dc?210:20);
  }
  // A source switch must not zero out genuine loss evidence.
  q.observe({...good,rttSource:"DC",lost:12,lossRatio:.1},13000);
  assert.deepEqual(q.observe({...good,rttSource:"ICE",lost:10,lossRatio:.1},14000),{budget:85});
});

test("fixed resolution adapts only bitrate across loss, stale reports, idle and zoom",()=>{
  for(const level of [0,1,3,4,5]){
    const q=new AdaptiveQuality();
    assert.deepEqual(q.selectResolution(level,0),{level,budget:100});
    const loss={...good,lost:10,lossRatio:.1};
    assert.deepEqual(feed(q,loss,12),[85,70,55,45].map(budget=>({budget})));
    assert.deepEqual(feed(q,{...good,fresh:false},12,12000),[]);
    assert.deepEqual(feed(q,{...good,idle:true,sourceFps:6,fps:6},28,24000),
      [55,65,75,85,95,100].map(budget=>({budget})));
    assert.deepEqual(feed(q,{...good,zoomed:true},10,52000),[]);
    assert.equal(q.sharp(63000),null);
    assert.equal(q.level,level);
    q.selectResolution("auto",64000);
    assert.ok(feed(q,loss,12,64000).some(c=>c.level===4));
  }
});
