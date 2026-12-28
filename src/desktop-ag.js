import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { paths } from './paths.js';
import { hub } from './hub.js';
import { bytes, inspectSession } from './native.js';
import { cancelRequested } from './runner.js';

export function desktopOnline(h) {
  const beat=h.getPref('desktop.heartbeat');
  return beat?.version===1 && beat.api && Date.now()-beat.at<20000;
}

function read(id, fn) {
  const db = new DatabaseSync(path.join(paths.geminiHome,'antigravity','conversations',id+'.db'),{readOnly:true});
  try { db.exec('PRAGMA busy_timeout=3000'); return fn(db); }
  finally { db.close(); }
}

export function taggedAnswer(rows, tag) {
  let matched=false, answer;
  for (const row of rows) {
    if (row.step_type===14) {
      if (matched) throw Error('User intervened. Check the original desktop conversation.');
      matched=Buffer.from(bytes(bytes(row.step_payload,19),2)).toString().startsWith(tag);
    } else if (matched && row.step_type===15 && row.status===3) {
      try { answer=Buffer.from(bytes(bytes(row.step_payload,20),1)).toString(); }
      catch { answer=undefined; }
    }
  }
  return answer;
}

export async function sendDesktop(task) {
  const h=hub(), id=task.id, target=task.options.session_id;
  if (!desktopOnline(h)) throw Error('Enable Duet desktop inbox in the Antigravity desktop plugin. No CLI fallback was sent.');
  const offset=read(target,db=>db.prepare('SELECT MAX(idx) AS n FROM steps').get().n);
  if (cancelRequested(id)) return h.updateTask(id,{status:'cancelled'});
  h.updateTask(id,{external_id:target,meta:{backend:'desktop',delivery:'pending',pending_at:Date.now()}});
  const start=Date.now();
  let last;
  while (Date.now()-start<1800000) {
    const {delivery,delivery_error}=h.getTask(id).meta;
    if (cancelRequested(id)) {
      const removed=h.db.prepare("UPDATE tasks SET status='cancelled',finished_at=? WHERE id=? AND json_extract(meta,'$.delivery')='pending'").run(new Date().toISOString(),id);
      if (removed.changes) return;
      throw Error('Delivery has started. Stop the reply in Antigravity.');
    }
    if (delivery==='failed') throw Error('Desktop delivery: '+delivery_error);
    if (delivery==='pending' && Date.now()-start>60000) throw Error('Desktop sidecar did not accept the message.');
    if (delivery==='claimed' && Date.now()-start>110000) throw Error('No desktop receipt. Check the window before retrying.');
    if (delivery!==last) h.recordActivity(id,0,'Antigravity desktop delivery: '+delivery);
    last=delivery;
    if (delivery==='sent') {
      const rows=read(target,db=>db.prepare('SELECT step_type,status,step_payload FROM steps WHERE idx>? AND step_type IN (14,15) ORDER BY idx').all(offset));
      const result=taggedAnswer(rows,'[duet task '+id+']');
      if (result) {
        let info;
        try { info=inspectSession('antigravity',target,task.cwd); }
        catch(e) { if (!e.message.includes('busy')) throw e; }
        if (info) {
          if (info.model!==task.options.model) throw Error('Desktop model changed. Check the original response.');
          return h.updateTask(id,{status:'done',result,meta:{steps:rows.length}});
        }
      }
    }
    await sleep(3000);
  }
  throw Error('Desktop reply timed out. Do not resend before checking the window.');
}
