const { transformSync } = require("esbuild");
const tsSource = file => transformSync(require("node:fs").readFileSync(file,"utf8"),{loader:"ts",format:"esm",target:"es2022"}).code.replace(/export\s*\{[\s\S]*?\};?\s*$/m, "");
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
      hidden: id === "typing" || id === "frameWait",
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
const enterButton = elem("enter");
enterButton.dataset = { key: "Enter" };
let timer, repeat;
const storedView = new Map();
const persistentView = new Map();
const windowEvents = {};
const sandbox = {
  sessionStorage: {
    getItem: key => storedView.get(key) ?? null,
    setItem: (key, value) => storedView.set(key, String(value)),
    removeItem: key => storedView.delete(key),
  },
  localStorage: {
    getItem: key => persistentView.get(key) ?? null,
    setItem: (key, value) => persistentView.set(key, String(value)),
    removeItem: key => persistentView.delete(key),
  },
  addEventListener: (name, fn) => { (windowEvents[name] ??= []).push(fn); },
  document: {
    getElementById: elem,
    querySelectorAll: () => [heldDelete, enterButton],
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
vm.runInContext(tsSource("desktop.ts"), sandbox);
vm.runInContext(tsSource("fieldKeyboard.ts"), sandbox);
vm.runInContext(tsSource("panelTypes.ts"), sandbox);
vm.runInContext(tsSource("rtcPolicy.ts"), sandbox);
vm.runInContext(
  tsSource("app.ts")
    .split(/function bindSurface\(\)\s*\{/)[1]
    .split(/return \{\s*open,\s*prefs,/)[0] + "\nsend=(data)=>globalThis.capture(data);",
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
assert.equal(sends.reduce((sum, item) => sum + item.dy, 0), -255, "linear touch travel excluding the initial dead zone");
sends = [];
fire("pointerdown", 220, 170);
fire("pointermove", 220, 161);
fire("pointerup", 220, 161);
assert.deepEqual(sends, [{kind:"scroll",x:0.5,y:0.48,dx:0,dy:-2}], "a tiny swipe should not jump");
sends = [];
// Gerçek zamanlı hızlı fiske: yalnız bırakınca, azalan ivme; yeni temas anında keser.
fire("pointerdown",220,180);now-=94;fire("pointermove",220,150);now-=94;fire("pointermove",220,110);now-=94;fire("pointerup",220,109);
const directCount=sends.length;assert.ok(Math.abs(sends.reduce((n,c)=>n+c.dy,0))>100,"fast motion travels farther than slow motion of the same distance");assert.equal(typeof timer,"function");
timer();assert.equal(sends.length,directCount+1);const firstTail=sends.at(-1).dy;assert.ok(firstTail<0);
timer();assert.ok(Math.abs(sends.at(-1).dy)<Math.abs(firstTail));
fire("pointerdown",220,120);assert.equal(vm.runInContext("flingTimer",sandbox),null);fire("pointerup",220,120);
sends = [];
fire("pointerdown",220,180);now-=94;fire("pointermove",220,140);now+=200;fire("pointerup",220,140);
assert.equal(vm.runInContext("flingTimer",sandbox),null,"Holding still before release must not coast");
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
assert.equal(sends[0].x, 0.255);
assert.equal(sends[0].y, 0.248);
// Safari may reposition the video while a finger is still on the glass.
sends = [];
fire("pointerdown", 220, 175);
elem("viewport").scrollTop = 180;
fire("pointerup", 222, 176);
elem("viewport").scrollTop = 0;
assert.equal(sends.length, 1);
assert.equal(sends[0].x, 0.5);
assert.equal(sends[0].y, 0.5);
sends=[];vm.runInContext('setPrecision(true)',sandbox);fire('pointerdown',220,175);assert.equal(elem('aimLens').hidden,false);fire('pointermove',250,195);assert.equal(sends.length,0);fire('pointerup',250,195);assert.equal(sends.length,1);assert.equal(sends[0].kind,'tap');assert.ok(Math.abs(sends[0].x-.527)<1e-8&&Math.abs(sends[0].y-.5288)<1e-8);assert.equal(elem('aimLens').hidden,true);
sends=[];fire('pointerdown',220,175);fire('pointercancel',240,190);fire('pointerup',240,190);assert.equal(sends.length,0);
fire('pointerdown',220,175);elem('viewport').scrollTop=110;fire('pointerup',240,175);elem('viewport').scrollTop=0;assert.equal(sends.length,0);
fire('pointerdown',220,175);fire('pointerdown',280,175,'touch',2);fire('pointerup',280,175,'touch',2);fire('pointerup',220,175);assert.equal(sends.length,0);
// Quick swipes scroll, holds allow vertical corrections. Neither can do both.
fire("pointerdown",220,210);now-=80;fire("pointermove",221,165);fire("pointerup",221,140);
assert.ok(sends.length && sends.every(m=>m.kind==="scroll" && m.dy<0));
assert.equal(elem("aimLens").hidden,true);
sends=[];
fire("pointerdown",220,175);
const corner=elem("aimLens").style.left;
now+=200;
fire("pointermove",222,125);
assert.equal(elem("aimLens").style.left,corner);
const heldTarget=vm.runInContext("gesture.current.y",sandbox);
fire("pointerup",224,127);
assert.equal(sends.length,1);
assert.equal(sends[0].kind,"tap");
assert.ok(heldTarget<.5 && heldTarget>0);
assert.equal(sends[0].y,heldTarget);
sends=[];
fire("pointerdown",220,210);now-=60;fire("pointerup",220,170);
assert.ok(sends.length && sends.every(m=>m.kind==="scroll"));
// Full corner sweeps on tall portrait and wide landscape viewports.
// Safari often sends a mostly vertical first sample on diagonal motion.
const savedRects=["screen","viewport","stage"].map(id=>[elem(id),elem(id).getBoundingClientRect]);
for(const [width,height] of [[390,660],[844,280]]) {
  for(const [el] of savedRects) el.getBoundingClientRect=()=>({left:0,top:0,width,height});
  const r=vm.runInContext("imageGeometry()",sandbox);
  for(const [x,y] of [[1,0],[0,1],[0,0],[1,1]]) {
    sends=[];
    const sx=r.left+(x?r.width-12:12), sy=r.top+(y?r.height-12:12);
    const ex=r.left+(x?16:r.width-16), ey=r.top+(y?16:r.height-16);
    fire("pointerdown",sx,sy);
    now-=90;fire("pointermove",sx,sy+(y?-20:20));
    now-=90;fire("pointermove",ex,ey);
    assert.equal(sends.length,0);
    const target=vm.runInContext("gesture.current",sandbox);
    assert.ok(Math.abs(target.x-(1-x))<1e-8 && Math.abs(target.y-(1-y))<1e-8);
    fire("pointerup",ex,ey);
    assert.equal(sends.length,1);
    assert.equal(sends[0].kind,"tap");
    assert.equal(sends[0].x,target.x);
    assert.equal(sends[0].y,target.y);
  }
}
for(const [el,rect] of savedRects) el.getBoundingClientRect=rect;
const travel=vm.runInContext("aimTravel",sandbox);
for(const room of [0,5,28,120,240,390,844]) {
  let previous=0;
  for(let step=0;step<=room+2;step++) {
    const d=travel(step,room);
    assert.ok(d>=previous && d<=room);
    assert.ok(Math.abs(d+travel(-step,room))<1e-8);
    previous=d;
  }
  assert.equal(previous,room);
}
console.log("PASS portrait and landscape corner-to-corner aiming without scroll or overshoot");
vm.runInContext('setPrecision(false)',sandbox);
console.log("PASS precision scroll, held adjustment, stable lens and lift jitter");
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
assert.deepEqual(sends.map(s => s.kind), ["dragStart","dragMove","dragEnd"]);
sends = [];
fire("pointermove",220,175,"mouse");
assert.deepEqual(sends, [{kind:"move",x:0.5,y:0.5}]);
sends = [];
sends = [];
fire("pointerdown", 200, 110);
fire("pointercancel", 200, 120);
fire("pointerup", 200, 120);
assert.equal(sends.length, 0);
console.log(
  "PASS: swipe up/down, anchored coordinates, tap, explicit drag, mouse and cancel",
);

sends = [];
fire("pointerdown", 120, 175);
timer();
assert.equal(elem("screen").classList.contains("holding"), true);
fire("pointermove", 210, 175);
fire("pointerup", 250, 175);
assert.deepEqual(
  sends.map((x) => x.kind),
  ["dragStart", "dragMove", "dragMove"],
);
assert.equal(sends[2].x, 0.575);
repeat();
assert.equal(sends.at(-1).kind, "dragHold");
fire("pointerdown", 240, 170);
fire("pointermove", 300, 180);
fire("pointerup", 310, 180);
assert.equal(sends.filter((x) => x.kind === "dragStart").length, 1);
assert.equal(sends.at(-1).kind, "dragMove");
fire("pointerdown", 120, 150);
fire("pointerup", 120, 150);
assert.deepEqual(sends.at(-1), { kind: "dragEnd", x: 0.725, y: 0.52 });
assert.equal(sends.filter((x) => x.kind === "dragEnd").length, 1);
assert.equal(repeat, null);
assert.equal(elem("screen").classList.contains("holding"), false);
sends = [];
fire("pointerdown", 120, 175);
timer();
fire("pointercancel", 120, 175);
assert.deepEqual(
  sends.map((x) => x.kind),
  ["dragStart", "dragEnd"],
);
assert.equal(repeat, null);
sends = [];
fire("pointerdown", 120, 175);
fire("pointermove", 120, 120);
assert.equal(timer, null);
fire("pointerup", 120, 120);
assert.ok(sends.every((x) => x.kind === "scroll"));
sends = [];
fire("pointerdown", 120, 175);
timer();
fire("pointerdown", 220, 175, "touch", 2);
assert.deepEqual(
  sends.map((x) => x.kind),
  ["dragStart", "dragEnd"],
);
fire("pointercancel", 120, 175);
fire("pointercancel", 220, 175, "touch", 2);
assert.equal(repeat, null);
console.log("PASS: hold to drag, cancel, quick scroll and second finger");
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
fire("pointerdown", 220, 175);
fire("pointermove", 220, 125);
fire("pointerup", 220, 117);
assert.equal(sends.reduce((sum, item) => sum + item.dy, 0), -63, "2x zoom must halve remote scroll delta");
sends = [];
// Without horizontal overflow, the Mac still receives sideways scrolling.
const oldScroll = elem("viewport").scrollLeft;
fire("pointerdown", 220, 175);
fire("pointermove", 190, 175);
fire("pointerup", 190, 145);
assert.equal(elem("viewport").scrollLeft, oldScroll);
assert.equal(sends.at(-1).kind, "scroll");
assert.ok(sends.some((item) => item.kind === "scroll" && item.dx));
assert.ok(sends.some((item) => item.kind === "scroll" && item.dy));
sends = [];
elem("viewport").scrollWidth = 800;
fire("pointerdown", 220, 175);
fire("pointermove", 190, 178);
fire("pointerup", 170, 200);
assert.equal(elem("viewport").scrollLeft, oldScroll + 50);
assert.deepEqual(sends, []);
fire("pointerdown", 170, 175);
fire("pointerup", 220, 175);
assert.equal(elem("viewport").scrollLeft, oldScroll);
fire("pointerdown", 220, 175);
fire("pointerup", 225, 120);
assert.equal(sends.length, 1);
assert.equal(sends[0].dx, 0);
assert.ok(sends[0].dy < 0);
sends = [];
// Two fingers move the zoomed view even with Spaces selected.
fire("pointerdown", 170, 175, "touch", 1);
fire("pointerdown", 270, 175, "touch", 2);
fire("pointermove", 150, 175, "touch", 1);
fire("pointermove", 250, 175, "touch", 2);
assert.ok(elem("viewport").scrollLeft > oldScroll);
assert.deepEqual(sends, []);
fire("pointerup", 150, 175, "touch", 1);
fire("pointerup", 250, 175, "touch", 2);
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
  "PASS: anchored pinch in/out, remaining-finger suppression, zoom scroll, drag cancellation",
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
body.style.setProperty = (key, value) => (stored[key] = value);
sandbox.innerHeight = 844;
sandbox.visualViewport = { height: 452, offsetTop: 318 };
elem("typing").hidden = false;
vm.runInContext("syncVisualViewport()", sandbox);
assert.equal(stored["--app-top"], "318px");
assert.equal(stored["--app-height"], "452px");
sandbox.visualViewport.offsetTop = 1200;
vm.runInContext("syncVisualViewport()", sandbox);
assert.equal(stored["--app-top"], "392px");
elem("typing").hidden = true;
vm.runInContext("syncVisualViewport()", sandbox);
assert.equal(stored["--app-top"], "0px");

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
text.setRangeText = (insert,from,to,mode)=>{
  text.value=text.value.slice(0,from)+insert+text.value.slice(to);
  if(mode==="preserve")text.setSelectionRange(text.value.length,text.value.length);
};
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
assert.equal(text.value, "Türkçe İ ı ş ğ ö ü 😃");
vm.runInContext("resetTextBuffer()", sandbox);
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
vm.runInContext("resetTextBuffer()", sandbox);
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
vm.runInContext("resetTextBuffer()", sandbox);
const emailAndLetters = "eEe deneme@example.com iİıI çÇğĞöÖşŞüÜ";
for (const c of emailAndLetters) {
  text.value += c;
  key("input", { inputType: "insertText", data: c });
}
assert.equal(sends.map((x) => x.text).join(""), emailAndLetters);
console.log("PASS: e/E, repeated letters, email and Turkish keyboard");
sends = [];
vm.runInContext("resetTextBuffer()", sandbox);
for (const c of "aş".repeat(256)) {
  text.value += c;
  text.selectionStart = text.selectionEnd = text.value.length;
  key("input", {inputType:"insertText",data:c});
}
assert.equal(sends.length,512);
assert.ok(sends.every(x=>x.kind==="text" && x.text.length===1));
text.value += "x";
key("input",{inputType:"insertText"});
assert.equal(sends.length,512);
assert.equal(text.value,"aş".repeat(256));
vm.runInContext("resetTextBuffer()", sandbox);
text.value = "e";
key("input",{inputType:"insertText"});
text.value += "\u0301";
key("input",{inputType:"insertText"});
assert.deepEqual(sends.at(-1), {kind:"edit",move:0,erase:1,text:"e\u0301"});
text.value="";
key("input",{inputType:"deleteContentBackward"});
assert.deepEqual(sends.at(-1),{kind:"key",key:"Backspace"});
assert.equal(text.value,sentinel);
console.log("PASS: 512 immediate appends, length cap and combining mark edit");
sends = [];
vm.runInContext("resetTextBuffer()", sandbox);
text.value = "deneme";
text.selectionStart = text.selectionEnd = 6;
key("input", { inputType: "insertText" });
text.value = "deXeme";
text.selectionStart = text.selectionEnd = 3;
key("input", { inputType: "insertText" });
assert.deepEqual(sends.at(-1), { kind: "edit", move: -3, erase: 1, text: "X" });
sends = [];
vm.runInContext("resetTextBuffer()", sandbox);
const link = "https://example.invalid/İstanbul";
text.value = link;
text.selectionStart = text.selectionEnd = link.length;
key("input", {inputType:"insertText"});
text.value = "";
text.selectionStart = text.selectionEnd = 0;
sandbox.capture = () => false;
key("input", {inputType:"deleteContentBackward"});
assert.equal(text.value, link, "A failed send must leave the previous draft visible");
assert.equal(text.selectionStart, link.length);
sandbox.capture = (x) => sends.push({ ...x });
text.value = "";
text.selectionStart = text.selectionEnd = 0;
key("input", {inputType:"deleteContentBackward"});
assert.deepEqual(sends.at(-1), {kind:"edit",move:0,erase:link.length,text:"",expected:link});
assert.equal(text.value,sentinel);
console.log("PASS: full URL delete carries the exact span and rejected sends keep the draft");
console.log("PASS: replace a selection in the middle of text");
vm.runInContext("resetTextBuffer();editAckSupported=true",sandbox);
sends = [];
text.value=link;
text.setSelectionRange(link.length, link.length);
key("input",{inputType:"insertText"});
text.value="";
text.setSelectionRange(0,0);
key("input",{inputType:"deleteContentBackward"});
const guarded = sends.at(-1);
assert.equal(guarded.expected,link);
assert.equal(guarded.editID,1);
const expiry = timer;
text.value=sentinel+"s";
text.setSelectionRange(text.value.length,text.value.length);
key("input",{inputType:"insertText"});
key("keydown",{key:"Enter"});
assert.equal(sends.length,2);
expiry();
assert.equal(elem("draftWarning").hidden,false);
vm.runInContext("finishEdit(1,true)",sandbox);
assert.equal(text.value.replaceAll("\u200b",""),"s");
assert.equal(sends.length,2,"Late ACK cannot submit, delete, or replay queued keys");
vm.runInContext("resetTextBuffer();editAckSupported=false",sandbox);
sandbox.capture = () => false;
text.value=sentinel+"yeni";
key("input",{inputType:"insertText"});
assert.equal(text.value.replaceAll("\u200b",""),"yeni");
assert.equal(elem("draftWarning").hidden,false);
sandbox.capture = (x) => sends.push({...x});
vm.runInContext("resetTextBuffer()",sandbox);
assert.equal(elem("draftWarning").hidden,true);
console.log("PASS: edit timeout keeps newer draft, drops queued Enter and ignores late success");
vm.runInContext('mode="tap"; applyZoom(1)', sandbox);
function swipe(dx, dy) {
  sends = [];
  for (const [type, x, y] of [
    ["pointerdown", 0, 0],
    ["pointermove", dx, dy],
    ["pointerup", dx, dy],
  ]) {
    fire(type, 140 + x, 150 + y);
    fire(type, 240 + x, 150 + y, "touch", 2);
  }
  return sends;
}
for (const [dx, dy, key] of [
  [-42, 0, "right"],
  [42, 0, "left"],
  [0, -42, "mission"],
  [0, 42, "windows"],
]) {
  assert.deepEqual(swipe(dx, dy), [{ kind: "shortcut", key }]);
}
vm.runInContext(
  'preference("horizontal","scroll"); preference("vertical","scroll")',
  sandbox,
);
for (const [dx, dy] of [
  [60, 0],
  [-60, 0],
  [0, -60],
  [0, 60],
]) {
  assert.deepEqual(swipe(dx, dy), [
    { kind: "scroll", x: 0.425, y: 0.4, dx: dx * 2.5, dy: dy * 2.5 },
  ]);
}
assert.deepEqual(swipe(0, 0), [{ kind: "right", x: 0.425, y: 0.4 }]);
// iPhone Safari can move the second finger without a matching pointermove.
sends = [];
const touch = (x1, y1, x2, y2) => ({
  touches: [
    { clientX: x1, clientY: y1 },
    { clientX: x2, clientY: y2 },
  ],
  preventDefault() {},
});
elem("viewport").listeners.touchstart(touch(140, 150, 240, 150));
elem("viewport").listeners.touchmove(touch(140, 90, 240, 90));
assert.equal(sends[0]?.kind, "scroll");
assert.ok(sends[0].dy < 0);
elem("viewport").listeners.touchcancel({ touches: [], preventDefault() {} });
sends = [];
elem("viewport").listeners.touchstart(touch(140, 150, 240, 150));
elem("viewport").listeners.touchmove(touch(200, 150, 300, 150));
assert.equal(sends[0]?.kind, "scroll");
assert.ok(sends[0].dx > 0);
elem("viewport").listeners.touchcancel({ touches: [], preventDefault() {} });
// Finger spacing can drift during a swipe. That should still scroll.
sends = [];
elem("viewport").listeners.touchstart(touch(140, 150, 240, 150));
elem("viewport").listeners.touchmove(touch(132, 100, 252, 104));
assert.equal(sends[0]?.kind, "scroll");
assert.equal(vm.runInContext("zoomScale", sandbox), 1);
elem("viewport").listeners.touchcancel({ touches: [], preventDefault() {} });
vm.runInContext('mode="right"', sandbox);
assert.equal(swipe(0, 0)[0].kind, "right");
vm.runInContext('mode="tap"', sandbox);
vm.runInContext(
  'preference("horizontal","spaces"); preference("vertical","windows")',
  sandbox,
);
assert.deepEqual(swipe(-66, 0), [{ kind: "shortcut", key: "right" }]);
assert.deepEqual(swipe(0, -66), [{ kind: "shortcut", key: "mission" }]);
// One finger leads by 30px before its partner catches up on iOS.
const surface = elem("viewport").listeners;
for (const [dx, dy, key] of [
  [1, 0, "left"],
  [-1, 0, "right"],
  [0, 1, "windows"],
  [0, -1, "mission"],
]) {
  sends = [];
  const pair = (a, b) =>
    touch(190 + a * dx, 165 + a * dy, 190 + b * dx, 165 + b * dy);
  surface.touchstart(pair(-45, 45));
  surface.touchmove(pair(-45, 75));
  surface.touchmove(pair(-5, 87));
  surface.touchmove(pair(15, 108));
  surface.touchend({ touches: [] });
  assert.equal(vm.runInContext("zoomScale", sandbox), 1);
  assert.deepEqual(sends, [{ kind: "shortcut", key }]);
}
sends = [];
surface.touchstart(touch(140, 150, 240, 150));
surface.touchmove(touch(140, 150, 270, 150));
surface.touchmove(touch(110, 150, 270, 150));
assert.equal(vm.runInContext("zoomScale", sandbox), 1.6);
surface.touchend({ touches: [] });
assert.deepEqual(sends, []);
const target = vm.runInContext("norm({clientX:190,clientY:150})", sandbox);
surface.touchstart(touch(140, 150, 240, 150));
surface.touchend({ touches: [] });
assert.deepEqual(sends, [{ kind: "right", ...target }]);
sends = [];
surface.touchstart(touch(140, 150, 240, 150));
surface.touchcancel({ touches: [] });
assert.deepEqual(sends, []);
for (const scale of [5, 6, 7, 9, 10, 12]) {
  vm.runInContext(`applyZoom(${scale})`, sandbox);
  assert.equal(vm.runInContext("zoomScale", sandbox), Math.min(scale, 10));
  const anchor = vm.runInContext("norm({clientX:190,clientY:150})", sandbox);
  sends = [];
  fire("pointerdown", 140, 150);
  fire("pointerdown", 240, 150, "touch", 2);
  surface.touchstart(touch(140, 150, 240, 150));
  surface.touchmove(touch(135, 153, 247, 155));
  now += 295;
  fire("pointerup", 247, 155, "touch", 2);
  surface.touchend({ touches: [{ clientX: 135, clientY: 153 }] });
  fire("pointerup", 135, 153);
  surface.touchend({ touches: [] });
  assert.deepEqual(sends, [{ kind: "right", ...anchor }]);
  sends = [];
  surface.touchstart(touch(140, 150, 240, 150));
  surface.touchmove(touch(107, 150, 273, 150));
  surface.touchend({ touches: [] });
  assert.deepEqual(sends, []);
}
console.log(
  "PASS: 5–10x two-finger taps with Safari movement and staggered lift",
);
vm.runInContext("applyZoom(1)", sandbox);
console.log(
  "PASS: two-finger horizontal/vertical scroll, secondary click, Spaces and Mission Control",
);
function threeFinger(dx, release = true) {
  sends = [];
  for (const [id, x] of [
    [1, 120],
    [2, 180],
    [3, 240],
  ])
    fire("pointerdown", x, 150, "touch", id);
  for (const [id, x] of [
    [1, 120],
    [2, 180],
    [3, 240],
  ])
    fire("pointermove", x + dx, 150, "touch", id);
  const preview = elem("viewport").style.transform || "";
  if (release) {
    for (const [id, x] of [
      [1, 120],
      [2, 180],
      [3, 240],
    ])
      fire("pointerup", x + dx, 150, "touch", id);
  }
  return preview;
}
assert.equal(threeFinger(-80), "translate3d(-71.89303068751524px,0,0)");
assert.deepEqual(sends, [{ kind: "shortcut", key: "right" }]);
assert.match(threeFinger(80), /^translate3d\(/);
assert.deepEqual(sends, [{ kind: "shortcut", key: "left" }]);
threeFinger(-20);
assert.deepEqual(sends, []);
sends = [];
threeFinger(-80, false);
for (const [id, x] of [
  [1, 120],
  [2, 180],
  [3, 240],
])
  fire("pointermove", x - 8, 150, "touch", id);
for (const [id, x] of [
  [1, 112],
  [2, 172],
  [3, 232],
])
  fire("pointerup", x, 150, "touch", id);
assert.deepEqual(sends, []);
sends = [];
const threeTouch = (...xs) => ({
  touches: xs.map((x) => ({ clientX: x, clientY: 150 })),
  preventDefault() {},
});
surface.touchstart(threeTouch(120, 180));
surface.touchstart(threeTouch(120, 180, 240));
surface.touchmove(threeTouch(40, 100, 160));
assert.deepEqual(sends, []);
surface.touchend({ touches: [{ clientX: 100, clientY: 150 }, { clientX: 160, clientY: 150 }] });
surface.touchend({ touches: [{ clientX: 160, clientY: 150 }] });
surface.touchend({ touches: [] });
assert.deepEqual(sends, [{ kind: "shortcut", key: "right" }]);
vm.runInContext("cancelAll()", sandbox);
console.log(
  "PASS: three-finger desktop swipe follows the fingers and switches only on release",
);

sends = [];
text.focus = () => (sandbox.document.activeElement = text);
vm.runInContext(
  "fields = [[0.35,0.35,0.3,0.3,1]]; fieldsAt=performance.now();",
  sandbox,
);
fire("pointerdown", 80, 80);
fire("pointerup", 80, 80);
assert.equal(elem("typing").hidden, true);
fire("pointerdown", 220, 175);
fire("pointerup", 220, 175);
assert.equal(elem("typing").hidden, false);
assert.equal(sandbox.document.activeElement, text);
assert.ok(sends.at(-1).tapID);
console.log("PASS: touch focuses a mapped text field, not an unrelated target");

// Only explicit Enter may submit. A text mutation or a delayed result cannot.
text.blur = () => { sandbox.document.activeElement = null; };
const openKeyboard = () => vm.runInContext("toggleTyping(true)", sandbox);
const captureSuccess = sandbox.capture;
sandbox.capture = event => { sends.push({...event}); return true; };
const trustedEnter = (overrides={}) => key("keydown",{key:"Enter",code:"Enter",isTrusted:true,...overrides});
openKeyboard();
sends=[];
for (const inputType of ["insertLineBreak","insertParagraph"]) {
  prevented=false;
  key("beforeinput",{inputType});
  assert.equal(prevented,true);
  text.value=sentinel+"\n";
  key("input",{inputType,cancelable:false});
  assert.equal(text.value,sentinel);
}
for (const overrides of [{isTrusted:false},{keyCode:229},{repeat:true},{shiftKey:true},
  {code:"Space"},{isComposing:true},{defaultPrevented:true}]) trustedEnter(overrides);
enterButton.onclick({isTrusted:false,detail:1});
assert.deepEqual(sends,[]);
assert.equal(elem("typing").hidden,false);
vm.runInContext('waitForEdit(false,"paste")',sandbox);
trustedEnter();
enterButton.onclick({isTrusted:true,detail:1});
vm.runInContext("finishEdit(pendingEdit.id,true)",sandbox);
assert.deepEqual(sends,[]);
assert.equal(elem("typing").hidden,false);
text.value="taslak\n";
key("input",{inputType:"insertReplacementText"});
assert.deepEqual(sends,[]);
assert.equal(elem("draftWarning").hidden,false);
assert.equal(text.value,"taslak\n");
for (const submit of [
  () => trustedEnter(),
  () => trustedEnter({code:"NumpadEnter"}),
  () => enterButton.onclick({isTrusted:true,detail:1}),
]) {
  openKeyboard();
  sends = [];
  submit();
  assert.deepEqual(sends, [{ kind: "key", key: "Enter" }]);
  assert.equal(elem("typing").hidden, true);
  assert.equal(sandbox.document.activeElement, null);
  assert.equal(body.classList.contains("typing-open"), false);
  key("beforeinput", { inputType: "insertLineBreak" });
  assert.equal(sends.length, 1);
}
openKeyboard();
sends = [];
key("keydown", { key: "Enter", isComposing: true });
assert.deepEqual(sends, []);
assert.equal(elem("typing").hidden, false);
sandbox.capture = () => false;
trustedEnter();
assert.equal(elem("typing").hidden, false);
assert.equal(sandbox.document.activeElement, text);
sandbox.capture = captureSuccess;
vm.runInContext("toggleTyping(false)", sandbox);
console.log("PASS: Enter closes keyboard only after successful delivery (native, software, panel, IME, failure)");

// iOS: geç odak yanıtı paneli sahte açık göstermemeli; gerçek viewport açılınca aktif olur.
sandbox.navigator = {maxTouchPoints: 5};
sandbox.innerHeight = 844;
sandbox.visualViewport = {width:390,height:844,offsetTop:0};
body.classList.add = key => body.classList.toggle(key,true);
body.classList.remove = key => body.classList.toggle(key,false);
vm.runInContext("syncVisualViewport();focusField(1,false,77)",sandbox);
assert.equal(vm.runInContext("autoKeyboard.state",sandbox),"pending");
assert.equal(elem("keyboard").classList.contains("active"),false);
assert.equal(body.classList.contains("typing-open"),false);
vm.runInContext("expireAutoKeyboard(77)",sandbox);
assert.equal(elem("typing").hidden,true);
vm.runInContext("focusField(1,true,78);receiveFieldTap({fieldTap:78,fieldType:0})",sandbox);
assert.equal(elem("typing").hidden,true);
vm.runInContext("focusField(1,true,79)",sandbox);
vm.runInContext("receiveFieldTap({fieldTap:79,fieldType:-1})",sandbox);
assert.equal(vm.runInContext("autoKeyboard.state",sandbox),"pending");
sandbox.visualViewport.height=450;
sandbox.visualViewport.offsetTop=200;
vm.runInContext("syncVisualViewport()",sandbox);
assert.equal(elem("keyboard").classList.contains("active"),true);
assert.equal(vm.runInContext("autoKeyboard.state",sandbox),"open");
vm.runInContext("receiveFieldTap({fieldTap:79,fieldType:0})",sandbox);
assert.equal(elem("keyboard").classList.contains("active"),true);
assert.equal(vm.runInContext("autoKeyboard.state",sandbox),"open");
console.log("PASS: auto focus pending, negative response, timeout and actual software keyboard confirmation");
// Klavye kapanışında sonraki Safari olayı beklenmeden son düzen ve animasyon başlar.
sandbox.visualViewport.height=450;
sandbox.visualViewport.offsetTop=200;
let closeAnimations=0;
const oldScreenRect=elem("screen").getBoundingClientRect;
elem("screen").getBoundingClientRect=function() {
  const r=oldScreenRect.call(this);
  return {...r,top:stored["--app-height"]==="450px" ? 50 : 210};
};
elem("screen").animate=(frames,options)=>{
  closeAnimations++;
  assert.equal(options.duration,240);
  assert.match(frames[0].transform,/translate\(0px,-160px\)/);
  return {cancel(){}};
};
vm.runInContext("syncVisualViewport();toggleTyping(false)",sandbox);
assert.equal(elem("typing").hidden,true);
assert.equal(body.classList.contains("typing-open"),false);
assert.equal(stored["--app-height"],"844px");
assert.equal(closeAnimations,1);
sandbox.visualViewport.height=630;
sandbox.visualViewport.offsetTop=80;
vm.runInContext("syncVisualViewport()",sandbox);
assert.equal(stored["--app-height"],"844px");
sandbox.visualViewport.height=844;
sandbox.visualViewport.offsetTop=0;
vm.runInContext("syncVisualViewport()",sandbox);
assert.equal(stored["--app-height"],"844px");
assert.equal(stored["--app-top"],"0px");
assert.equal(closeAnimations,1);
assert.equal(vm.runInContext("keyboardClosing",sandbox),null);
elem("screen").getBoundingClientRect=oldScreenRect;
delete elem("screen").animate;
console.log("PASS: immediate single keyboard-close animation");
elem("privacy").setAttribute=()=>{};
text.setAttribute=(name,value)=>{text[name]=value;};
vm.runInContext("focusField(2,true,90);focusField(1,false,90)",sandbox);
assert.equal(vm.runInContext("privateMode",sandbox),true);
assert.deepEqual([text.autocorrect,text.autocomplete,text.spellcheck],["off","off",false]);
vm.runInContext("focusField(1,false,91)",sandbox);
assert.equal(vm.runInContext("privateMode",sandbox),false);
assert.deepEqual([text.autocorrect,text.autocomplete,text.spellcheck],["on","on",true]);
vm.runInContext("togglePrivacy();focusField(1,false,92)",sandbox);
assert.equal(vm.runInContext("privateMode",sandbox),true);
vm.runInContext("togglePrivacy();toggleTyping(false)",sandbox);
console.log("PASS: manual shield stays on; automatic privacy ends only on another confirmed normal field");
delete sandbox.navigator;
const actions = [];
sandbox.window = { dispatchEvent: (e) => actions.push([e.type, e.detail]) };
sandbox.CustomEvent = class {
  constructor(type, init) {
    this.type = type;
    this.detail = init.detail;
  }
};
const tapButton = (type, trusted, age) => {
  vm.runInContext(
    `fields=[[0.35,0.35,0.3,0.3,${type}]];fieldsAt=performance.now()-${age}`,
    sandbox,
  );
  fire("pointerdown", 220, 175);
  elem("screen").listeners.pointerup({
    pointerId: 1,
    clientX: 220,
    clientY: 175,
    isTrusted: trusted,
  });
};
tapButton(3, true, 0);
vm.runInContext('preference("autoMic",true,false)', sandbox);
tapButton(3, false, 0);
tapButton(3, true, 1500);
assert.deepEqual(actions, [["mic-request", 3]]);
tapButton(3, true, 0);
tapButton(4, true, 0);
assert.deepEqual(actions, [
  ["mic-request", 3],
  ["mic-tap", 3],
  ["mic-tap", 4],
]);
console.log(
  "PASS: automatic mic requires opt-in, trusted touch and a recent target",
);

vm.runInContext("mode='tap';fields=[];applyZoom(1);cancelAll()", sandbox);
sends = [];
fire("pointerdown", 180, 155);
fire("pointerup", 180, 155);
fire("pointerdown", 187, 151);
fire("pointerup", 187, 151);
assert.equal(sends[1].clicks, 2);
assert.equal(sends[1].x, sends[0].x);
assert.equal(sends[1].y, sends[0].y);
for(const finish of ["pointerup","pointercancel"]) {
  sends=[];
  vm.runInContext("cancelAll()",sandbox);
  fire("pointerdown",185,150); fire("pointerup",185,150);
  fire("pointerdown",187,151); fire("pointermove",190,175);
  fire("pointermove",240,180);
  fire(finish,255,185);
  assert.deepEqual(sends.map(s=>s.kind),["tap","dragStart","dragMove","dragMove","dragEnd"]);
  assert.equal(sends[1].clicks,2);
  assert.equal(sends[1].x,sends[0].x);
  assert.equal(sends[1].y,sends[0].y);
  assert.equal(repeat,null);
}
sends=[];
fire("pointerdown",185,150);fire("pointerup",185,150);
fire("pointerdown",185,150);timer();repeat();fire("pointerup",185,150);
assert.deepEqual(sends.map(s=>s.kind),["tap","dragStart","dragHold","dragEnd"]);
assert.equal(sends[1].clicks,2);
console.log("PASS double-tap drag: word selection, hold, release and cancellation");
sends = [];
fire("pointerdown", 140, 150);
now += 80;
fire("pointerdown", 190, 150, "touch", 2);
surface.touchstart(touch(140, 150, 190, 150));
surface.touchmove(touch(133, 154, 203, 155));
surface.touchend({ touches: [] });
assert.equal(sends.length, 1);
assert.equal(sends[0].kind, "right");
assert.equal(sends[0].x, 0.3);
console.log("PASS: Finder double click, staggered close two-finger tap");

vm.runInContext('cancelAll();mode="tap";applyZoom(1)',sandbox);
sends = [];
fire("pointerdown",200,160,"mouse");
fire("pointermove",220,170,"mouse");
repeat();
fire("pointercancel",220,170,"mouse");
assert.deepEqual(sends.map(x=>x.kind),["dragStart","dragMove","dragHold","dragEnd"]);
sends = [];
fire("pointerdown",200,160,"touch",2);
fire("pointermove",240,175,"mouse");
fire("pointerup",200,160,"touch",2);
assert.deepEqual(sends.map(x=>x.kind),["tap"]);
const mapKey = vm.runInContext("desktopKey",sandbox);
assert.equal(mapKey({key:"ş"}).text,"ş");
assert.equal(mapKey({key:"@",ctrlKey:true,altKey:true,getModifierState:()=>true}).text,"@");
assert.equal(mapKey({key:"Tab",altKey:true}),undefined);
assert.equal(mapKey({key:"e",isComposing:true}),undefined);
assert.equal(mapKey({key:"ArrowRight",ctrlKey:true}).key,"right");
assert.equal(mapKey({key:"f",metaKey:true}).key,"find");
console.log("PASS: hybrid input, held drag cancellation, Turkish keyboard, AltGr and shortcuts");

// Yakınlaştırma ve konum arka plan olayını beklemeden saklanır.
const reloadFrame = () => {
  vm.runInContext(`screenBox.naturalWidth=screenBox.naturalHeight=0;
    screenBox.style.width=screenBox.style.height="";
    $("viewport").scrollLeft=$("viewport").scrollTop=0;
    zoomScale=1;viewCenter=null;viewEnabled=false;restoreZoom=undefined;
    dimensions(1600,1000)`, sandbox);
};
reloadFrame();
vm.runInContext("applyZoom(4);recordCenter()", sandbox);
assert.equal(JSON.parse(storedView.get("rs-resume-view")).scale, 4);
elem("viewport").scrollLeft = 850;
elem("viewport").scrollTop = 500;
vm.runInContext("recordCenter()", sandbox);
// Çok hızlı yenileme, son kaydı senkron yazar.
for (const fn of windowEvents.pagehide) fn();
const savedView = JSON.parse(storedView.get("rs-resume-view"));
assert.ok(savedView.anchor.x > 0.6 && savedView.anchor.y > 0.5);
for (let i=0;i<2;i++) {
  reloadFrame();
  assert.equal(vm.runInContext("zoomScale",sandbox),4);
  const actual = vm.runInContext("norm({clientX:220,clientY:175},true)",sandbox);
  assert.ok(Math.abs(actual.x-savedView.anchor.x)<1e-6 && Math.abs(actual.y-savedView.anchor.y)<1e-6);
  assert.equal(JSON.parse(storedView.get("rs-resume-view")).scale,4);
}
// Safari tamamen kapanınca yeni sekmenin sessionStorage alanı boş olur.
storedView.clear();
reloadFrame();
assert.equal(vm.runInContext("zoomScale",sandbox),4);
const reopened = vm.runInContext("norm({clientX:220,clientY:175},true)",sandbox);
assert.ok(Math.abs(reopened.x-savedView.anchor.x)<1e-6 && Math.abs(reopened.y-savedView.anchor.y)<1e-6);
assert.deepEqual(Object.keys(JSON.parse(persistentView.get("rs-resume-view"))).sort(), ["anchor","scale"]);
vm.runInContext("applyZoom(1);recordCenter()",sandbox);
assert.equal(storedView.has("rs-resume-view"),false);
assert.equal(persistentView.has("rs-resume-view"),false);
vm.runInContext("applyZoom(3);recordCenter();forgetView();rememberView()",sandbox);
assert.equal(storedView.has("rs-resume-view"),false);
assert.equal(persistentView.has("rs-resume-view"),false);
console.log("PASS: zoom scale, screen position, repeated reload, browser reopen, fit reset and logout");

sandbox.devicePixelRatio=3;
elem("frameWait").hidden=true;
elem("screen").naturalWidth=2048;
elem("screen").naturalHeight=1280;
vm.runInContext("applyZoom(1);pixelZoom()",sandbox);
assert.ok(Math.abs(parseFloat(elem("screen").style.width)*3-2048)<0.01);
assert.ok(Math.abs(parseFloat(elem("screen").style.height)*3-1280)<0.01);
console.log("PASS pixel zoom maps the decoded stream onto a 3x screen");
