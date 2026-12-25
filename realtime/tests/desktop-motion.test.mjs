import test from "node:test";
import assert from "node:assert/strict";
import { desktopMotion } from "../desktop.ts";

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
