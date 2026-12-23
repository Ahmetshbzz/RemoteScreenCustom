import test from "node:test";
import assert from "node:assert/strict";
import { followSession } from "../resume.mjs";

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
  assert.equal(closed, 1);
  hidden(false);
  finish({ ok: true, status: 200 });
  await tick();
  assert.equal(count, 2);
  hidden(true);
  hidden(false);
  finish({ ok: false, status: 401 });
  await tick();
  assert.equal(ended, 1);
  assert.equal(count, 2);
  stop();
  const logout = start();
  hidden(true);
  hidden(false);
  logout();
  finish({ ok: true, status: 200 });
  await tick();
  assert.equal(count, 3);
  assert.equal(closed, 3);
});
