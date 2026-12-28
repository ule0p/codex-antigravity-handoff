// Launched by the Antigravity desktop plugin. Only consume explicit desktop requests.
import { hub } from './hub.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { localAppData } from './paths.js';
import path from 'node:path';
import fs from 'node:fs';
import { inspectSession } from './native.js';
import { cancelRequested } from './runner.js';

const api = path.join(localAppData(),'Programs','antigravity','resources','bin','language_server.exe');
const h = hub();
const run = promisify(execFile);
function pulse() {
  h.setPref('desktop.heartbeat',{pid:process.pid,at:Date.now(),api:fs.existsSync(api),version:1});
}
async function deliver() {
  const row=h.db.prepare("SELECT id FROM tasks WHERE status='running' AND to_agent='antigravity' AND from_agent='codex' AND json_extract(meta,'$.delivery')='pending' ORDER BY created_at LIMIT 1").get();
  if (!row) return;
  const id=row.id;
  if (!h.db.prepare("UPDATE tasks SET meta=json_set(meta,'$.delivery','claimed') WHERE id=? AND status='running' AND json_extract(meta,'$.delivery')='pending'").run(id).changes) return;
  try {
    const task=h.getTask(id);
    const opt=task.options;
    if (!opt.native || opt.store!=='antigravity' || !/^t_[a-f0-9]{8}$/.test(id) || cancelRequested(id) ||
        Date.now()-task.meta.pending_at>60000 || !Number.isFinite(task.meta.pending_at)) throw Error('Expired or invalid task.');
    const info=inspectSession('antigravity',opt.session_id,task.cwd);
    if (info.store!==opt.store || info.model!==opt.model) throw Error('Session changed before delivery.');
    const text='[duet task '+id+'] 来自 Codex · '+(opt.allow_edits?'允许指定修改':'只读，请勿编辑文件')+
      '\n直接在本窗口答复，结果会自动传回。请勿再次派工，用户的纠正优先。\n\n'+task.prompt;
    await run(api,['agentapi','send-message','--as-user','--model='+opt.model,opt.session_id,text],
      {windowsHide:true,timeout:45000,maxBuffer:131072});
    h.updateTask(id,{meta:{delivery:'sent'}});
  } catch (e) {
    const reason = e.stderr ? String(e.stderr).slice(0,400) : e.code ? String(e.code) : e.message;
    h.updateTask(id,{meta:{delivery:'failed',delivery_error:reason}});
  }
}
pulse();
setInterval(pulse,5000);
setInterval(()=>deliver().catch(()=>console.error('Duet inbox unavailable')),1200);
