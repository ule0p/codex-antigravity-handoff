// Submit to the existing owner. Never start, interrupt or unlock someone else's turn.
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { cancelRequested } from './runner.js';
import { hub } from './hub.js';

export function matchReply(turns, marker, pending = false) {
  for (const turn of turns) {
    const items = turn.items || [];
    const index = items.findIndex(i => i.type === 'userMessage' && i.content?.some(c =>
      c.type === 'text' && c.text?.startsWith(marker)));
    if (index < 0) continue;
    // A separate app-server reconstructs the owner's unfinished last turn as
    // interrupted. Never expose a partial answer or resend the message.
    if (pending && turn === turns[0] && turn.status === 'interrupted')
      return { id: turn.id, provisional: true, count: items.length };
    if (turn.status === 'inProgress') return { id: turn.id };
    if (turn.status !== 'completed') throw Error('Desktop turn ended: ' + turn.status);
    const after = items.slice(index + 1);
    if (after.some(i => i.type === 'userMessage')) throw Error('User intervened in the desktop turn. Review the answer there.');
    const answers = after.filter(i => i.type === 'agentMessage' && i.text && i.phase !== 'commentary');
    const answer = answers.at(-1)?.text;
    if (!answer) throw Error('No final answer for this desktop turn. Check the original window.');
    return { id: turn.id, answer };
  }
}

export async function queueDesktop(server, task, h = hub(), cancelled = cancelRequested, pause = sleep) {
  const threadId = task.options.session_id, id = task.id;
  const marker = '[duet task ' + id + ']';
  const text = marker + ' 来自 Antigravity · ' + (task.options.allow_edits ? '允许修改指定文件' : '只读，请勿编辑文件') +
    '\n请在此对话中直接答复，回复会自动传回。不要回调对方。如用户介入，优先听从用户。\n\n' + task.prompt;
  if (cancelled(id)) return h.updateTask(id,{status:'cancelled'});
  const { queuedSubmission: entry } = await server.request('thread/queue/add', {
    threadId, clientUserMessageId: randomUUID(), input: [{type:'text', text}]
  });
  if (!entry?.id) throw Error('Queue receipt missing. Check the desktop before retrying.');
  h.updateTask(id,{external_id:threadId,meta:{desktop_queue:entry.id}});
  h.recordActivity(id,0,'Sent to the existing Codex desktop queue');
  let started = false, missing = 0, previous, unchanged = 0;
  const deadline = Date.now() + 30 * 60_000;
  while (Date.now() < deadline) {
    if (cancelled(id)) {
      const list = await server.request('thread/queue/list',{threadId,limit:100});
      if (list.data.some(q => q.id === entry.id)) {
        const removed = await server.request('thread/queue/delete',{threadId,queuedSubmissionId:entry.id});
        if (!removed.deleted) throw Error('Queue entry already taken. Check Codex before retrying.');
        return h.updateTask(id,{status:'cancelled',error:'Removed bridge message from queue.'});
      }
      throw Error('Already delivered. Stop the turn in Codex if needed. The bridge stopped waiting.');
    }
    const {data} = await server.request('thread/turns/list',{threadId,limit:6,itemsView:'full',deferImages:true});
    const match = matchReply(data,marker,true);
    const signature = match?.provisional ? match.id + ':' + match.count : null;
    unchanged = signature && previous === signature ? unchanged + 1 : 0;
    previous = signature;
    if (unchanged >= 36) throw Error('Desktop turn still interrupted after 3 minutes without updates. No automatic resend.');
    if (match?.answer) return h.updateTask(id,{status:'done',result:match.answer,meta:{turn_id:match.id,steps:1}});
    if (match && !started) {
      started = true;
      h.recordActivity(id,0,'Codex is replying in the existing desktop thread');
    }
    if (!match) {
      const list = await server.request('thread/queue/list',{threadId,limit:100});
      missing = list.data.some(q => q.id === entry.id) || data.some(t => t.status === 'inProgress') || list.nextCursor ? 0 : missing + 1;
      if (missing >= 24) throw Error('Message was removed, edited or consumed. Check Codex. No automatic resend.');
    }
    await pause(5000);
  }
  throw Error('No reply within 30 minutes. Message may still be queued. Inspect Codex before retrying.');
}
