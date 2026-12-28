import test from 'node:test';
import assert from 'node:assert/strict';
import { queueDesktop, matchReply } from '../src/desktop-queue.js';

const task = {id:'t_check',options:{session_id:'original'},prompt:'test'};
const marker = '[duet task t_check]';
const entry = {id:'only-our-id'};
const user = text => ({type:'userMessage',content:[{type:'text',text}]});
const reply = text => ({type:'agentMessage',text});
const turn = {id:'turn1',status:'completed',items:[user(marker+' hello'),reply('answer')]};
const other = {...turn,id:'other',items:[user('unrelated'),reply('private')]};
function fixture(routes) {
  const calls = [];
  const server = {request: async (method,p) => {
    calls.push(method);
    assert.equal(p.threadId,'original');
    if (method === 'thread/queue/add') {
      assert.ok(p.input[0].text.startsWith(marker));
      return {queuedSubmission: entry};
    }
    return routes[method](p);
  }};
  const h = {updateTask:(id,data)=>data,recordActivity:()=>{}};
  return { calls, run: (cancel=()=>false) => queueDesktop(server,task,h,cancel,async()=>{}) };
}
test('only return the marked turn; user intervention never becomes a peer response',()=>{
  assert.equal(matchReply([other],marker),undefined);
  assert.equal(matchReply([other,turn],marker).answer,'answer');
  assert.throws(()=>matchReply([{...turn,items:[...turn.items,user('stop'),reply('private')]}],marker),/intervened/);
  assert.throws(()=>matchReply([{...turn,status:'interrupted'}],marker),/interrupted/);
});
test('owner consumes one message without starting another turn',async()=>{
  const pages = [[other],[{...turn,status:'inProgress'}],[other,turn]];
  const f = fixture({'thread/turns/list':()=>({data:pages.shift()}),'thread/queue/list':()=>({data:[entry]})});
  assert.equal((await f.run()).result,'answer');
  assert.equal(f.calls.filter(m=>m==='thread/queue/add').length,1);
  assert.ok(!f.calls.includes('turn/start'));
});
test('cancel only our own pending entry and never interrupt an existing client',async()=>{
  let n=0;
  const f=fixture({'thread/queue/list':()=>({data:[{id:'unrelated'},entry]}),'thread/queue/delete':p=>{
    assert.equal(p.queuedSubmissionId,entry.id);return {deleted:true};
  }});
  assert.equal((await f.run(()=>++n===2)).status,'cancelled');
  assert.ok(!f.calls.includes('turn/interrupt'));
});
test('no resend when a user removes a queued message',async()=>{
  const f=fixture({'thread/turns/list':()=>({data:[other]}),'thread/queue/list':()=>({data:[]})});
  await assert.rejects(f.run(),/No automatic resend/);
  assert.equal(f.calls.filter(x=>x==='thread/queue/add').length,1);
});

test('transient interruption from a second reader does not fail a live turn',async()=>{
  const pages = [[{...turn,status:'interrupted'}],[turn]];
  const f=fixture({'thread/turns/list':()=>({data:pages.shift()})});
  assert.equal((await f.run()).result,'answer');
  assert.equal(f.calls.filter(x=>x==='thread/queue/add').length,1);
});
test('persistent interruptions terminate without replay or partial replies',async()=>{
  const f=fixture({'thread/turns/list':()=>({data:[{...turn,status:'interrupted'}]})});
  await assert.rejects(f.run(),/still interrupted/);
  assert.equal(f.calls.filter(x=>x==='thread/queue/add').length,1);
});
