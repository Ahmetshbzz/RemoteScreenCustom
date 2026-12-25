import {test} from 'node:test';
import assert from 'node:assert/strict';
import {AutoKeyboardState,targetForTouch} from '../fieldKeyboard.ts';
test('terminal tab excludes underlying broad text area; text and password stay distinct',()=>{
 const map=[[0,0,.5,.9,1],[0,.05,.5,.08,0],[.6,.1,.3,.06,2]];
 assert.equal(targetForTouch(map,{x:.2,y:.08},30),null);
 assert.equal(targetForTouch(map,{x:.2,y:.6},30)[4],1);
 assert.equal(targetForTouch(map,{x:.7,y:.13},30)[4],2);
 assert.equal(targetForTouch(map,{x:.7,y:.13},1900),null);
});
test('a stale response cannot cancel a different tap; only real visibility activates',()=>{
 const s=new AutoKeyboardState();s.begin(5);assert.equal(s.reject(4),false);assert.equal(s.expire(5),true);
 assert.equal(s.visible(),true);assert.equal(s.expire(5),false);assert.equal(s.reject(5),false);assert.equal(s.state,'open');s.clear();assert.equal(s.reject(5),false);
});
