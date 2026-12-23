const assert = require("node:assert/strict"),
  fs = require("fs"),
  vm = require("vm");
const nodes = {};
let sends = [],
  now = 0;
function elem(id) {
  if (nodes[id]) return nodes[id];
  const classes = new Set(),
    el = {
      hidden: false,
      listeners: {},
      style: {},
      scrollLeft: 0,
      scrollTop: 0,
      clientWidth: 400,
      clientHeight: 250,
      naturalWidth: 1600,
      naturalHeight: 1000,
      classList: {
        contains: (x) => classes.has(x),
        toggle(x, v) {
          if (v === undefined) v = !classes.has(x);
          v ? classes.add(x) : classes.delete(x);
          return v;
        },
      },
      addEventListener(e, cb) {
        this.listeners[e] = cb;
      },
      setPointerCapture() {},
      getBoundingClientRect() {
        if (id !== "screen")
          return { left: 20, top: 50, width: 400, height: 250 };
        const v = elem("viewport"),
          w = parseFloat(this.style.width) || 400,
          h = parseFloat(this.style.height) || 250;
        return {
          left: 20 + Math.max(0, (400 - w) / 2) - v.scrollLeft,
          top: 50 + Math.max(0, (250 - h) / 2) - v.scrollTop,
          width: w,
          height: h,
        };
      },
    };
  nodes[id] = el;
  return el;
}
const heldDelete = elem("delete");
heldDelete.dataset = { key: "Backspace" };
let timer, repeat;
const sandbox = {
  document: {
    getElementById: elem,
    querySelectorAll: () => [heldDelete],
    addEventListener() {},
  },
  fetch: async () => ({ ok: false }),
  performance: { now: () => now },
  setTimeout(fn) {
    timer = fn;
    return 1;
  },
  setInterval(fn) {
    repeat = fn;
    return 2;
  },
  clearTimeout() {
    timer = null;
  },
  clearInterval() {
    repeat = null;
  },
  URL,
  console,
};
vm.createContext(sandbox);
vm.runInContext(
  fs
    .readFileSync("app.js", "utf8")
    .split(/export function bindSurface\(\)\s*\{/)[1]
    .split(/return \{\s*open\s*\}/)[0] +
    "\nsend=(data)=>globalThis.capture(data);",
  sandbox,
);
sandbox.capture = (x) => sends.push({ ...x });
const fire = (kind, x, y, type = "touch", id = 1) => {
  now += 110;
  elem("screen").listeners[kind]({
    pointerId: id,
    isPrimary: id === 1,
    pointerType: type,
    clientX: x,
    clientY: y,
    preventDefault() {},
  });
};
fire("pointerdown", 220, 200);
fire("pointermove", 220, 140);
fire("pointerup", 220, 90);
assert.equal(sends.length, 2);
assert.equal(sends[0].kind, "scroll");
assert.ok(sends[0].dy < 0);
assert.equal(sends[0].x, 0.5);
assert.equal(sends[0].y, 0.6);
assert.ok(sends[1].dy < 0);
sends = [];
fire("pointerdown", 220, 100);
fire("pointermove", 220, 160);
fire("pointerup", 220, 190);
assert.ok(sends.every((x) => x.kind === "scroll" && x.dy > 0));
sends = [];
fire("pointerdown", 120, 110);
fire("pointerup", 122, 112);
assert.equal(sends.length, 1);
assert.equal(sends[0].kind, "tap");
sends = [];
vm.runInContext('mode="drag"', sandbox);
fire("pointerdown", 100, 110);
fire("pointermove", 100, 190);
fire("pointerup", 100, 200);
assert.deepEqual(
  sends.map((x) => x.kind),
  ["dragStart", "dragMove", "dragEnd"],
);
sends = [];
fire("pointerdown", 100, 110);
fire("pointermove", 100, 130);
fire("pointercancel", 100, 132);
assert.equal(sends.at(-1).kind, "dragEnd");
sends = [];
vm.runInContext('mode="tap"', sandbox);
fire("pointerdown", 200, 110, "mouse");
fire("pointermove", 200, 190, "mouse");
fire("pointerup", 200, 200, "mouse");
assert.equal(sends.length, 0);
sends = [];
fire("pointerdown", 200, 110);
fire("pointercancel", 200, 120);
fire("pointerup", 200, 120);
assert.equal(sends.length, 0);
console.log(
  "PASS: swipe up/down, anchored coordinates, tap, explicit drag, mouse and cancel",
);

sends = [];
fire("pointerdown", 170, 175, "touch", 1);
fire("pointerdown", 270, 175, "touch", 2);
fire("pointermove", 120, 175, "touch", 1);
fire("pointermove", 320, 175, "touch", 2);
assert.equal(vm.runInContext("zoomScale", sandbox), 2);
let center = vm.runInContext("norm({clientX:220,clientY:175})", sandbox);
assert.ok(
  Math.abs(center.x - 0.5) < 0.0001 && Math.abs(center.y - 0.5) < 0.0001,
);
fire("pointerup", 320, 175, "touch", 2);
fire("pointermove", 135, 195, "touch", 1);
fire("pointerup", 135, 195, "touch", 1);
assert.deepEqual(sends, []);
// A zoomed one-finger swipe pans viewport, not Mac scroll.
const oldScroll = elem("viewport").scrollLeft;
fire("pointerdown", 220, 175);
fire("pointermove", 190, 175);
fire("pointerup", 190, 175);
assert.ok(elem("viewport").scrollLeft > oldScroll);
assert.deepEqual(sends, []);
// Contracting the fingers returns to fit and suppresses taps.
fire("pointerdown", 120, 175, "touch", 1);
fire("pointerdown", 320, 175, "touch", 2);
fire("pointermove", 170, 175, "touch", 1);
fire("pointermove", 270, 175, "touch", 2);
assert.equal(vm.runInContext("zoomScale", sandbox), 1);
fire("pointerup", 170, 175, "touch", 1);
fire("pointerup", 270, 175, "touch", 2);
assert.deepEqual(sends, []);
// Pinch cancels even explicit drag mode and doesn't send an input.
vm.runInContext('mode="drag"', sandbox);
fire("pointerdown", 170, 175, "touch", 1);
fire("pointerdown", 270, 175, "touch", 2);
fire("pointermove", 120, 175, "touch", 1);
fire("pointermove", 320, 175, "touch", 2);
fire("pointerup", 320, 175, "touch", 2);
fire("pointerup", 120, 175, "touch", 1);
assert.deepEqual(sends, []);
console.log(
  "PASS: anchored pinch in/out, remaining-finger suppression, zoom pan, drag cancellation",
);
// Simulate a keyboard-open iPhone visual viewport: reduce available frame
// height to fit both the full screen and remaining keyboard controls.
const body = elem("body");
body.classList.toggle("typing-open", true);
sandbox.document.body = body;
sandbox.document.querySelector = (s) => elem(s);
elem("remote").clientHeight = 220;
elem(".controls").offsetHeight = 40;
elem("typing").offsetHeight = 70;
elem(".bottom").offsetHeight = 18;
const stored = {};
elem("viewport").style.setProperty = (k, v) => (stored[k] = v);
vm.runInContext("fitKeyboardFrame()", sandbox);
assert.equal(stored["--keyboard-frame-height"], "92px");
elem("remote").clientHeight = 470;
vm.runInContext("fitKeyboardFrame()", sandbox);
assert.equal(stored["--keyboard-frame-height"], "250px");
console.log(
  "PASS: keyboard frame height constrained by remaining visible space",
);
// Text input: software-keyboard Backspace must stay enabled and each
// beforeinput/input path delivers exactly one deletion.
sends = [];
const text = elem("text");
text.setSelectionRange = (a, b) => {
  text.selectionStart = a;
  text.selectionEnd = b;
};
const sentinel = vm.runInContext("SENTINEL", sandbox);
assert.equal(text.value, sentinel);
let prevented = false;
const key = (event, params = {}) =>
  text.listeners[event]({
    inputType: "",
    key: "",
    cancelable: true,
    isComposing: false,
    preventDefault() {
      prevented = true;
    },
    ...params,
  });
for (let i = 0; i < 15; i++) {
  prevented = false;
  key("keydown", { key: "Backspace", repeat: i > 0 });
  assert.equal(prevented, false);
  key("beforeinput", { inputType: "deleteContentBackward" });
  assert.equal(prevented, true);
  assert.equal(text.value, sentinel);
}
assert.equal(sends.length, 15);
assert.ok(sends.every((x) => x.kind === "key" && x.key === "Backspace"));
sends = [];
key("beforeinput", { inputType: "deleteContentBackward", cancelable: false });
text.value = sentinel.slice(1);
key("input", { inputType: "deleteContentBackward" });
assert.deepEqual(sends, [{ kind: "key", key: "Backspace" }]);
assert.equal(text.value, sentinel);
sends = [];
text.value = sentinel + "Türkçe İ ı ş ğ ö ü 😃";
key("input", { inputType: "insertText" });
assert.deepEqual(sends, [{ kind: "text", text: "Türkçe İ ı ş ğ ö ü 😃" }]);
assert.equal(text.value, sentinel);
sends = [];
key("compositionstart");
text.value = sentinel + "ç";
key("input", { inputType: "insertCompositionText", isComposing: true });
assert.deepEqual(sends, []);
key("compositionend");
assert.deepEqual(sends, [{ kind: "text", text: "ç" }]);
key("input", { inputType: "insertCompositionText" });
assert.equal(sends.length, 1);
assert.ok(sends.every((x) => !(x.text || "").includes("\u200b")));
console.log(
  "PASS: native repeated Backspace, non-cancelable fallback, Turkish/emoji, IME once, sentinel never sent",
);
sends = [];
heldDelete.listeners.pointerdown({ isPrimary: true, preventDefault() {} });
assert.equal(sends.length, 1);
timer();
repeat();
repeat();
heldDelete.listeners.pointercancel();
assert.equal(repeat, null);
assert.equal(sends.length, 4);
assert.ok(sends.every((x) => x.key === "Backspace"));
console.log("PASS: held delete and cancellation");

sends = [];
const emailAndLetters = "eEe deneme@example.com iİıI çÇğĞöÖşŞüÜ";
for (const c of emailAndLetters) {
  text.value = sentinel + c;
  key("input", { inputType: "insertText", data: c });
}
assert.equal(sends.map(x => x.text).join(""), emailAndLetters);
console.log("PASS: e/E, repeated letters, email and Turkish keyboard");
