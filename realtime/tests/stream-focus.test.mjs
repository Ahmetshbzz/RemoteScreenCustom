import test from "node:test";
import assert from "node:assert/strict";
import {visibleRegion} from "../streamFocus.ts";
import {decodeControlMessage} from "../controlWire.ts";

test("focus excludes portrait letterbox and covers the entire scrolled landscape viewport",()=>{
  const portrait={left:0,top:0,width:400,height:900};
  assert.deepEqual(visibleRegion({left:-200,top:200,width:800,height:500},portrait),[250,0,750,1000]);
  const landscape={left:30,top:0,width:900,height:400};
  assert.deepEqual(visibleRegion({left:-870,top:-600,width:1800,height:1000},landscape),[500,600,1000,1000]);
  assert.equal(visibleRegion(landscape,landscape),false);
  assert.equal(visibleRegion(null,portrait),false);
  assert.equal(visibleRegion({...portrait,left:500},portrait),false);
  assert.deepEqual(visibleRegion({...portrait,width:1200,left:-200},portrait),[166,0,500,1000]);
});

test("focus uses a negotiated feature and actual encoded frame flags",()=>{
  assert.deepEqual(decodeControlMessage('{"focusSupported":true,"stats":{"focused":1}}'),
    {focusSupported:true,stats:{focused:true}});
  assert.deepEqual(decodeControlMessage('{"focusSupported":"true","stats":{"focused":"1"}}'),{stats:{}});
});
