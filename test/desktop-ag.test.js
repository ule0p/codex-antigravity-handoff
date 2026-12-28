import test from 'node:test';
import assert from 'node:assert/strict';
import {desktopOnline,taggedAnswer} from '../src/desktop-ag.js';
const tag='[duet task t_01234567]';
function step(type,text) {
  const value=Buffer.from(text);
  const user=type===14;
  const payload=Buffer.from([user?154:162,1,value.length+2,user?18:10,value.length,...value]);
  return {step_type:type,status:3,step_payload:payload};
}
const ask=step(14,tag+' check');
const answer=step(15,'ok');
test('desktop reply belongs to the specific sender marker',()=>{
  assert.equal(taggedAnswer([step(14,'old'),step(15,'private'),ask,answer],tag),'ok');
  assert.equal(taggedAnswer([step(14,'mention '+tag),answer],tag),undefined);
  assert.equal(taggedAnswer([ask,step(15,'draft'),step(15,'final')],tag),'final');
  assert.equal(taggedAnswer([ask,{...answer,status:1}],tag),undefined);
});
test('a user correction is never reported as a peer reply',()=>{
  assert.throws(()=>taggedAnswer([ask,answer,step(14,'stop'),step(15,'private')],tag),/intervened/);
});
test('offline and stale plugin state block silent delivery',()=>{
  const ready={version:1,at:Date.now(),api:true};
  assert.ok(desktopOnline({getPref:()=>ready}));
  for(const v of [null,{...ready,api:false},{...ready,at:Date.now()-50000},{...ready,version:0}])
    assert.ok(!desktopOnline({getPref:()=>v}));
});
