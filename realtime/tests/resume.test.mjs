import test from "node:test";
import assert from "node:assert/strict";
import { followSession } from "../resume.ts";

test("Safari background, duplicate resume events, expired session and explicit logout", async () => {
  globalThis.window = new EventTarget();
  globalThis.document = Object.assign(new EventTarget(), {
    body: { classList: { add() {} } },
    hidden: false,
  });
  let count = 0,
    closed = 0,
    ended = 0,
    finish;
  globalThis.fetch = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const start = () =>
    followSession({
      open() {
        count++;
        return () => {
          closed++;
        };
      },
      report() {},
      dismiss() {},
      end() {
        ended++;
      },
    });
  function hidden(value) {
    document.hidden = value;
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event(value ? "pagehide" : "pageshow"));
  }
  const stop = start();
  hidden(true);
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(closed, 1);
  hidden(false);
  finish({ ok: true, status: 200 });
  await tick();
  assert.equal(count, 2);
  hidden(true);
  await new Promise((resolve) => setTimeout(resolve, 350));
  hidden(false);
  finish({ ok: false, status: 401 });
  await tick();
  assert.equal(ended, 1);
  assert.equal(count, 2);
  stop();
  const logout = start();
  hidden(true);
  await new Promise((resolve) => setTimeout(resolve, 350));
  hidden(false);
  logout();
  finish({ ok: true, status: 200 });
  await tick();
  assert.equal(count, 3);
  assert.equal(closed, 3);
});
test("brief backgrounding keeps the same sockets and wakes once", async () => {
  globalThis.window = new EventTarget();
  globalThis.document = Object.assign(new EventTarget(), {
    body: { classList: { add() {} } },
    hidden: false,
  });
  let opened = 0,
    woke = 0,
    closed = 0;
  const stop = followSession({
    open() {
      opened++;
      const dispose = () => closed++;
      dispose.suspend = () => true;
      dispose.wake = () => {
        woke++;
        return true;
      };
      return dispose;
    },
    report() {},
    dismiss() {},
    end() {
      assert.fail();
    },
  });
  window.dispatchEvent(new Event("pagehide"));
  await new Promise((resolve) => setTimeout(resolve, 350));
  window.dispatchEvent(new Event("pageshow"));
  window.dispatchEvent(new Event("pageshow"));
  assert.deepEqual([opened, woke, closed], [1, 1, 0]);
  stop();
});

test("a failed socket constructor retries without an extra login", async () => {
  globalThis.window = new EventTarget();
  globalThis.document = Object.assign(new EventTarget(), {
    body: { classList: { add() {} } },
    hidden: false,
  });
  let attempts = 0;
  globalThis.fetch = async () => ({ ok: true, status: 200 });
  const stop = followSession({
    open() {
      if (++attempts === 1) throw new Error("network transition");
      return () => {};
    },
    report() {},
    dismiss() {},
    end() {
      assert.fail();
    },
  });
  window.dispatchEvent(new Event("online"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(attempts, 2);
  stop();
});

test("focus recovers a failed Safari wake even without pageshow", async () => {
  globalThis.window = new EventTarget();
  globalThis.document = Object.assign(new EventTarget(), {
    body: { classList: { add() {} } },
    hidden: false,
  });
  globalThis.fetch = async () => ({ ok: true, status: 200 });
  let opens = 0, closes = 0;
  const stop = followSession({
    open() {
      opens++;
      const dispose = () => closes++;
      dispose.suspend = () => true;
      dispose.wake = () => { throw new Error("socket closed"); };
      return dispose;
    },
    report() {}, dismiss() {}, end() { assert.fail(); },
  });
  window.dispatchEvent(new Event("pagehide"));
  await new Promise((resolve) => setTimeout(resolve, 350));
  window.dispatchEvent(new Event("focus"));
  window.dispatchEvent(new Event("pageshow"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([opens, closes], [2, 1]);
  stop();
});

test("mobile return after suspension verifies once and reopens only a valid session", async () => {
  const now = Date.now;
  const prior = Object.getOwnPropertyDescriptor(navigator, "maxTouchPoints");
  Object.defineProperty(navigator, "maxTouchPoints", { value: 5, configurable: true });
  let time = now();
  Date.now = () => time;
  try {
    for (const status of [200, 401]) {
      let opens = 0, checks = 0, ended = 0, closes = 0;
      globalThis.window = new EventTarget();
      globalThis.document = Object.assign(new EventTarget(), {
        body: { classList: { add() {} } }, hidden: false,
      });
      globalThis.fetch = async () => {
        checks++;
        return { ok: status === 200, status };
      };
      const stop = followSession({
        open() {
          opens++;
          const dispose = () => closes++;
          dispose.suspend = () => true;
          dispose.wake = () => assert.fail();
          return dispose;
        },
        report() {}, dismiss() {}, end() { ended++; },
      });
      try {
        document.hidden = true;
        document.dispatchEvent(new Event("visibilitychange"));
        await new Promise((resolve) => setTimeout(resolve, 350));
        time += 31000;
        document.hidden = false;
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("pageshow"));
        await new Promise((resolve) => setImmediate(resolve));
        window.dispatchEvent(new Event("pageshow"));
        assert.deepEqual([checks, closes, opens, ended],
          [1, 1, 1 + Number(status === 200), Number(status === 401)]);
      } finally {
        stop();
      }
    }
  } finally {
    Date.now = now;
    if (prior) Object.defineProperty(navigator, "maxTouchPoints", prior);
    else delete navigator.maxTouchPoints;
  }
});


test("presentation deadline repairs once, then reconnects even without source telemetry",async()=>{
  const {frameRecovery}=await import("../app.ts");
  for (const age of [0,250,1100,NaN,-1]) assert.equal(frameRecovery(age,false),"none");
  assert.equal(frameRecovery(1200,false),"refresh");
  assert.equal(frameRecovery(2300,true),"none");
  assert.equal(frameRecovery(3500,true),"reconnect");
  assert.equal(frameRecovery(5000,false),"refresh");
});

test("synchronous transport failure disposes the superseded open; transient retry preserves view",async()=>{
  globalThis.window=new EventTarget();
  globalThis.document=Object.assign(new EventTarget(),{body:{classList:{add(){}}},hidden:false});
  globalThis.fetch=async()=>({ok:true,status:200});
  const flags=[];let opens=0;
  const stop=followSession({
    open(report,fail){
      if(++opens===1)fail("failed immediately",true);
      return preserve=>flags.push(preserve);
    },
    report(){},dismiss(){},end(){assert.fail();}
  });
  try {
    window.dispatchEvent(new Event("online"));
    await new Promise(r=>setImmediate(r));
    assert.equal(opens,2);
    assert.deepEqual(flags,[true]);
  } finally {stop();}
  assert.deepEqual(flags,[true,false]);
});

test("long active PiP return uses the same media connection even on mobile",async()=>{
  const prior=Object.getOwnPropertyDescriptor(navigator,"maxTouchPoints");
  Object.defineProperty(navigator,"maxTouchPoints",{value:5,configurable:true});
  const now=Date.now;let time=now();Date.now=()=>time;
  const video={webkitPresentationMode:"picture-in-picture",webkitSetPresentationMode(){this.webkitPresentationMode="inline";}};
  globalThis.window=new EventTarget();
  globalThis.document=Object.assign(new EventTarget(),{body:{classList:{add(){}}},hidden:false,getElementById:()=>video});
  let opens=0,wakes=0,closes=0;
  const stop=followSession({
    open(){opens++;const dispose=()=>closes++;dispose.wake=()=>{wakes++;return true;};return dispose;},
    report(){},dismiss(){},end(){assert.fail();}
  });
  try{
    document.hidden=true;document.dispatchEvent(new Event("visibilitychange"));
    await new Promise(r=>setTimeout(r,350));
    time+=12000;
    document.hidden=false;document.dispatchEvent(new Event("visibilitychange"));
    assert.deepEqual([opens,wakes,closes],[1,1,0]);
  } finally {stop();Date.now=now;if(prior)Object.defineProperty(navigator,"maxTouchPoints",prior);else delete navigator.maxTouchPoints;}
});

test("delayed PiP exit cannot trigger two wakes on duplicate foreground events",()=>{
  const video=new EventTarget();
  let exits=0,wakes=0;
  globalThis.window=new EventTarget();
  globalThis.document=Object.assign(new EventTarget(),{
    hidden:false,body:{classList:{add(){}}},getElementById:()=>video,
    pictureInPictureElement:video,
    exitPictureInPicture(){exits++;return new Promise(()=>{});}
  });
  const stop=followSession({
    open(){const d=()=>{};d.wake=()=>{wakes++;return true;};return d;},
    report(){},dismiss(){},end(){assert.fail();}
  });
  try {
    window.dispatchEvent(new Event("pageshow"));
    assert.deepEqual([exits,wakes],[0,0]);
    document.hidden=true;
    document.dispatchEvent(new Event("visibilitychange"));
    document.hidden=false;
    document.dispatchEvent(new Event("visibilitychange"));
    for(const name of ["focus","online","pageshow"])window.dispatchEvent(new Event(name));
    assert.deepEqual([exits,wakes],[1,1]);
  } finally {stop();}
});

test("late PiP activation wakes a suspended stream or discards a dead one",async()=>{
  for (const result of ["ok","closed","throws"]) {
    const video=new EventTarget();
    let wakes=0,closes=0,suspends=0;
    globalThis.window=new EventTarget();
    globalThis.document=Object.assign(new EventTarget(),{
      hidden:false,body:{classList:{add(){}}},getElementById:()=>video
    });
    const stop=followSession({
      open(){
        const d=()=>closes++;
        d.suspend=()=>{suspends++;return true;};
        d.wake=()=>{wakes++;if(result==="throws")throw Error("closed");return result==="ok";};
        return d;
      },report(){},dismiss(){},end(){assert.fail();}
    });
    try {
      document.hidden=true;
      document.dispatchEvent(new Event("visibilitychange"));
      await new Promise(resolve=>setTimeout(resolve,340));
      document.pictureInPictureElement=video;
      video.dispatchEvent(new Event("enterpictureinpicture"));
      assert.deepEqual([suspends,wakes,closes],[1,1,result==="ok"?0:1]);
    } finally {stop();}
  }
});

test("hidden pageshow does not create a repeating 50 ms timer",async()=>{
  globalThis.window=new EventTarget();
  globalThis.document=Object.assign(new EventTarget(),{body:{classList:{add(){}}},hidden:false});
  let opens=0;
  const stop=followSession({open(){opens++;return()=>{};},report(){},dismiss(){},end(){assert.fail();}});
  const original=setTimeout;let shortTimers=0;
  globalThis.setTimeout=(fn,ms,...args)=>{if(ms===50)shortTimers++;return original(fn,ms,...args);};
  try{
    document.hidden=true;
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pageshow"));
    await new Promise(r=>original(r,110));
    assert.equal(opens,1);assert.equal(shortTimers,0);
  } finally{globalThis.setTimeout=original;stop();}
});

test("intentional codec switch reconnects preserving zoom and metrics", async () => {
  globalThis.window = new EventTarget();
  globalThis.document = Object.assign(new EventTarget(), {body:{classList:{add(){}}}, hidden:false});
  globalThis.fetch = async () => ({ok:true,status:200});
  let opens=0, dismissed=0, preserved;
  const stop=followSession({open(){opens++; return preserve=>{preserved=preserve;};}, report(){}, end(){assert.fail();}, dismiss(){dismissed++;}});
  window.dispatchEvent(new Event("remote-codec-change"));
  await new Promise(resolve=>setTimeout(resolve,400));
  assert.deepEqual([opens, dismissed, preserved],[2,0,true]);
  stop();
});

test("mobile tab can reuse its live connection after 15 seconds and releases it on unload",async()=>{
  const prior=Object.getOwnPropertyDescriptor(navigator,"maxTouchPoints");
  Object.defineProperty(navigator,"maxTouchPoints",{value:5,configurable:true});
  const original=Date.now;
  let now=original(),opens=0,wakes=0,closed=0;
  Date.now=()=>now;
  globalThis.window=new EventTarget();
  globalThis.document=Object.assign(new EventTarget(),{body:{classList:{add(){}}},hidden:false});
  const stop=followSession({
    open(){opens++;const d=()=>closed++;d.suspend=()=>true;d.wake=()=>{wakes++;return true;};return d;},
    report(){},dismiss(){},end(){assert.fail();}
  });
  try {
    document.hidden=true;
    document.dispatchEvent(new Event("visibilitychange"));
    await new Promise(resolve=>setTimeout(resolve,350));
    now+=15000;
    document.hidden=false;
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pageshow"));
    assert.deepEqual([opens,wakes,closed],[1,1,0]);
    window.dispatchEvent(Object.assign(new Event("pagehide"),{persisted:false}));
    assert.equal(closed,1);
  } finally {
    stop();Date.now=original;
    if(prior)Object.defineProperty(navigator,"maxTouchPoints",prior);
    else delete navigator.maxTouchPoints;
  }
});

test("first stream loss verifies immediately, flapping uses backoff until stable", async t=>{
  t.mock.timers.enable({apis:["setTimeout","Date"],now:1000});
  t.mock.method(performance,"now",()=>Date.now());
  globalThis.window=new EventTarget();
  globalThis.document=Object.assign(new EventTarget(),{body:{classList:{add(){}}},hidden:false});
  const failures=[],checks=[];
  globalThis.fetch=async path=>{
    assert.equal(path,"/api/status");
    checks.push(Date.now());
    return {ok:true,status:200};
  };
  const stop=followSession({
    open(report,fail){
      failures.push(()=>fail("closed",true));
      report({status:"frame",presented:true});
      return ()=>{};
    },
    report(){},dismiss(){},end(){assert.fail();}
  });
  try {
    failures[0]();
    assert.deepEqual(checks,[1000]);
    await Promise.resolve();
    failures[0](); // delayed close from a superseded socket
    for (const delay of [300,600,1200,2000,2000]) {
      const before=checks.length;
      failures.at(-1)();
      t.mock.timers.tick(delay-1);
      assert.equal(checks.length,before);
      t.mock.timers.tick(1);
      await Promise.resolve();
      assert.equal(checks.length,before+1);
    }
    t.mock.timers.tick(8000);
    failures.at(-1)();
    assert.equal(checks.at(-1),Date.now());
  } finally {stop();}
});

test("a brief hidden transition cancels a hung verification and ignores its stale 401", async()=>{
  globalThis.window=new EventTarget();
  globalThis.document=Object.assign(new EventTarget(),{body:{classList:{add(){}}},hidden:false});
  const queries=[];
  globalThis.fetch=(_,options)=>new Promise(resolve=>queries.push({resolve,signal:options.signal}));
  let opens=0,ended=0;
  const stop=followSession({
    open(){opens++;return ()=>{};},report(){},dismiss(){},end(){ended++;}
  });
  try {
    window.dispatchEvent(new Event("remote-codec-change"));
    assert.equal(queries.length,1);
    document.hidden=true;
    document.dispatchEvent(new Event("visibilitychange"));
    assert.equal(queries[0].signal.aborted,true);
    document.hidden=false;
    for (const name of ["focus","pageshow","online"]) window.dispatchEvent(new Event(name));
    assert.equal(queries.length,2);
    queries[1].resolve({ok:true,status:200});
    await Promise.resolve();
    queries[0].resolve({ok:false,status:401});
    await Promise.resolve();
    assert.deepEqual([opens,ended],[2,0]);
  } finally {stop();}
});

test("a long outage slows retries and a hidden tab stops polling", async t=>{
  t.mock.timers.enable({apis:["setTimeout","Date"],now:1000});
  t.mock.method(performance,"now",()=>Date.now());
  globalThis.window=new EventTarget();
  globalThis.document=Object.assign(new EventTarget(),{body:{classList:{add(){}}},hidden:false});
  let checks=0;
  globalThis.fetch=async()=>{checks++;return {ok:false,status:503};};
  const stop=followSession({
    open(){return ()=>{};},report(){},dismiss(){},end(){assert.fail();}
  });
  try {
    window.dispatchEvent(new Event("remote-codec-change"));
    await Promise.resolve();
    for (const delay of [300,600,1200,2000]) {
      t.mock.timers.tick(delay);
      await Promise.resolve();
    }
    assert.equal(checks,5);
    t.mock.timers.tick(180000);
    await Promise.resolve();
    t.mock.timers.tick(4999);
    assert.equal(checks,6);
    t.mock.timers.tick(1);
    await Promise.resolve();
    assert.equal(checks,7);
    document.hidden=true;
    document.dispatchEvent(new Event("visibilitychange"));
    t.mock.timers.tick(30000);
    assert.equal(checks,7);
  } finally {stop();}
});
