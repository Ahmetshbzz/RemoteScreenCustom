import test from "node:test";
import assert from "node:assert/strict";
import { desktopMotion } from "../desktop.ts";

test("half-pixel wheel deltas settle, preserve direction and never start a timer loop", async () => {
  const events = [];
  const motion = desktopMotion(event => events.push(event));
  try {
    for (let i=0;i<4;i++) {
      motion.queue("scroll",{x:.1,y:.2},.5,-.5);
      await new Promise(resolve=>setTimeout(resolve,35));
    }
    assert.deepEqual(events.map(e=>[e.dx,e.dy]),[[1,-1],[1,-1]]);
  } finally { motion.cancel(); }
});

test("a wheel burst keeps the final cursor position even when the mouse stops", async () => {
  const events = [];
  const motion = desktopMotion(event=>events.push(event));
  try {
    motion.queue("scroll",{x:.4,y:.2},-.5,1600);
    motion.queue("move",{x:.2,y:.1});
    motion.queue("move",{x:.6,y:.7});
    await new Promise(resolve=>setTimeout(resolve,130));
    assert.deepEqual(events.map(e=>e.kind),["scroll","scroll","scroll","move"]);
    assert.deepEqual(events.slice(0,3).map(e=>[e.dx,e.dy]),[[0,720],[0,720],[0,160]]);
    assert.deepEqual(events.at(-1),{kind:"move",x:.6,y:.7});
  } finally { motion.cancel(); }
});

test("wheel bursts retain movement, obey the per-event limit and cancel pending gesture", async () => {
  const events = [];
  const motion = desktopMotion((event) => events.push(event));
  try {
    motion.queue("scroll", { x: .5, y: .5 }, 1440, -1100);
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.deepEqual(events.map(event => [event.dx, event.dy]), [[720,-720],[720,-380]]);
    motion.queue("scroll", {x:.5, y:.5}, 1500, 0);
    motion.cancel();
    const length = events.length;
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(events.length, length);
  } finally { motion.cancel(); }
});
