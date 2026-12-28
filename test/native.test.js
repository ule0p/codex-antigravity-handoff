import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { agModel, inspectSession } from '../src/native.js';
import { buildAgyArgs, retryEligibility } from '../src/agy.js';
import { Hub } from '../src/hub.js';
import { pathToFileURL } from 'node:url';
import { workDir } from '../src/runner.js';

const id = '11111111-2222-4333-8444-555555555555';
const model = 'gemini-4-neon-medium';
const bytes = Buffer.from([26, model.length+3, 226, 1, model.length,...Buffer.from(model)]);
const options = { native:true, store:'antigravity', session_id:id, model, effort:'medium' };
test('does not infer settings from a catalog or broken data', () => {
  assert.deepEqual(agModel(bytes), { model, effort:'medium' });
  assert.throws(() => agModel(bytes.subarray(0,10)));
  assert.throws(() => agModel(Buffer.from(model)));
  assert.throws(() => inspectSession('codex','../a'));
  assert.throws(() => workDir({options}));
});
test('desktop selects native data directory and one tier, CLI keeps its own store', () => {
  const args = buildAgyArgs({options,prompt:'check'});
  assert.ok(args.includes('--app_data_dir=antigravity'));
  assert.equal(args[args.indexOf('--conversation')+1],id);
  assert.equal(args[args.indexOf('--model')+1],model);
  assert.ok(!args.includes('--effort'));
  assert.ok(!buildAgyArgs({options:{...options,store:'antigravity-cli'},prompt:'check'}).includes('--app_data_dir=antigravity'));
});
test('only retry undelivered eligibility errors', () => {
  const r = {status:'ERROR',conversation_id:'',num_turns:0,usage:{total_tokens:0},error:'Eligibility check failed: Get URL: EOF'};
  assert.ok(retryEligibility(r,false,0));
  for (const patch of [{num_turns:1},{conversation_id:id},{usage:null},{error:'permission denied'}])
    assert.ok(!retryEligibility({...r,...patch},false,0));
  assert.ok(!retryEligibility(r,true,0));
  assert.ok(!retryEligibility(r,false,2));
});
test('parallel native writers are rejected atomically', () => {
  const h = new Hub(':memory:');
  try {
    const create = () => h.createTask({from:'codex',to:'antigravity',title:'test',prompt:'ping',options});
    const first = create();
    assert.throws(create,/UNIQUE/);
    h.updateTask(first.id,{status:'done'});
    assert.ok(create().id);
  } finally { h.close(); }
});
test('actual local UUID routing, busy checks, missing IDs, workspace and duplicate guards', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'duet-test-'));
  const old = {...process.env};
  t.after(() => {
    for (const k of ['HOME','CODEX_HOME']) if (old[k]) process.env[k]=old[k]; else delete process.env[k];
    fs.rmSync(tmp,{recursive:true,force:true});
  });
  process.env.HOME=process.env.CODEX_HOME=tmp;
  const root=path.join(tmp,'.gemini','antigravity');
  const cli=path.join(tmp,'.gemini','antigravity-cli','conversations');
  fs.mkdirSync(path.join(root,'conversations'),{recursive:true});
  fs.mkdirSync(cli,{recursive:true});
  const fixture=(p,sql,...values)=>{
    const db=new DatabaseSync(p);
    try {db.exec(sql); db.prepare('INSERT INTO '+sql.split(' ')[2]+' VALUES ('+values.map(()=>'?').join(',')+')').run(...values);}
    finally {db.close();}
  };
  fixture(path.join(tmp,'state_5.sqlite'),'CREATE TABLE threads (id,cwd,model,reasoning_effort,archived)',id,tmp,'test','low',0);
  assert.equal(inspectSession('codex',id).effort,'low');
  assert.throws(()=>inspectSession('codex',id,cli));
  assert.throws(()=>inspectSession('antigravity',id));
  const summary=path.join(root,'conversation_summaries.db');
  fixture(summary,'CREATE TABLE conversation_summaries (conversation_id,workspace_uris,status,not_fully_idle)',id,JSON.stringify([pathToFileURL(tmp).href]),'CASCADE_RUN_STATUS_IDLE',0);
  fixture(path.join(root,'conversations',id+'.db'),'CREATE TABLE gen_metadata (idx,data)',0,bytes);
  assert.equal(inspectSession('antigravity',id).model,model);
  assert.throws(()=>inspectSession('antigravity',id,cli));
  const db=new DatabaseSync(summary);
  db.exec('UPDATE conversation_summaries SET not_fully_idle=1');
  db.close();
  assert.throws(()=>inspectSession('antigravity',id),/busy/);
  fs.writeFileSync(path.join(cli,id+'.db'),'');
  assert.throws(()=>inspectSession('antigravity',id),/duplicate/);
});
