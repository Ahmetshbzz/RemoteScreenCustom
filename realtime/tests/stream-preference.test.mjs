import test from "node:test";
import assert from "node:assert/strict";
import {streamPreference, readStreamPreference, saveStreamPreference, wantsHevc} from "../streamPreference.ts";
test("codec and resolution preferences persist independently, invalid values default safely", () => {
  const stored = new Map();
  globalThis.localStorage = {getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value)};
  assert.equal(readStreamPreference("codec"), "h265");
  assert.equal(readStreamPreference("idleFps"), "4");
  saveStreamPreference("idleFps", "8");
  assert.equal(readStreamPreference("idleFps"), "8");
  assert.equal(streamPreference("idleFps", "99"), "4");
  saveStreamPreference("codec", "h264");
  saveStreamPreference("quality", "5");
  assert.equal(readStreamPreference("codec"), "h264");
  assert.equal(readStreamPreference("quality"), "5");
  assert.equal(streamPreference("codec", "vp9"), "auto");
  saveStreamPreference("quality", "999");
  assert.equal(readStreamPreference("quality"), "auto");
  assert.equal(readStreamPreference("codec"), "h264");
  delete globalThis.localStorage;
  assert.equal(readStreamPreference("codec"), "h265");
});
test("explicit AVC disables HEVC; HEVC failures still fall back", () => {
  assert.equal(wantsHevc("h264", false), false);
  assert.equal(wantsHevc("h265", true), false);
  assert.equal(wantsHevc("h265", false), true);
  assert.equal(wantsHevc("auto", false), true);
});
test("touch devices default to adaptive idle but keep an explicit fixed rate",t=>{
  const stored=new Map();
  const original=Object.getOwnPropertyDescriptor(navigator,"maxTouchPoints");
  t.after(()=>{
    if(original)Object.defineProperty(navigator,"maxTouchPoints",original);
    else delete navigator.maxTouchPoints;
    delete globalThis.localStorage;
  });
  Object.defineProperty(navigator,"maxTouchPoints",{value:5,configurable:true});
  globalThis.localStorage={getItem:k=>stored.get(k),setItem:(k,v)=>stored.set(k,v)};
  assert.equal(readStreamPreference("idleFps"),"auto");
  saveStreamPreference("idleFps","4");
  assert.equal(readStreamPreference("idleFps"),"4");
  saveStreamPreference("idleFps","auto");
  assert.equal(readStreamPreference("idleFps"),"auto");
});
