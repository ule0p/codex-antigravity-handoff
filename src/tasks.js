// Delegation logic shared by the MCP server and the CLI.
import { inspectSession } from './native.js';
import path from 'node:path';
import { hub, AGENTS, TERMINAL } from './hub.js';
import { startRunner, refreshRunnerTask, cancelRunnerTask, cancelRequested, jobDir } from './runner.js';
import { agyInstalled, notInstalledMessage } from './agy.js';
import { getChoice, validate, perTaskCodexModel } from './models.js';
import { createWorktree, applyWorktree, removeWorktree } from './git.js';

export const MAX_OPEN_PER_AGENT = 4;
export const MAX_WAIT_SECONDS = 600;
export const DEFAULT_MAX_ROUNDS = 10;
const PRETTY = { codex: 'Codex', antigravity: 'Antigravity' };
const NO_HAND_ON = 'This session was itself handed a task through duet, so it cannot hand work on (this prevents loops between the two agents). Do the work yourself and put everything in your final answer.';

// ---- round limit ----------------------------------------------------------------------
// One conversation (a task and its follow-ups) may go back and forth this many rounds;
// then duet stops it so the user decides, instead of two agents using up tokens in a loop.

/** Rounds per conversation before duet stops and the user decides. */
export function maxRounds() {
  const fromEnv = Number(process.env.DUET_MAX_ROUNDS);
  if (Number.isInteger(fromEnv) && fromEnv > 0) return fromEnv;
  const pref = hub().getPref('max_rounds');
  return Number.isInteger(pref) && pref > 0 ? pref : DEFAULT_MAX_ROUNDS;
}

export function setMaxRounds(n) {
  const v = Number(n);
  if (!Number.isInteger(v) || v < 1 || v > 50) throw new Error('The round limit must be a whole number from 1 to 50.');
  hub().setPref('max_rounds', v);
  return v;
}

/** Which round of its conversation a task is (the first task is round 1). */
export function roundOf(task) {
  let n = 0;
  for (let t = task; t && n < 1000; t = t.parent_id ? hub().getTask(t.parent_id) : null) {
    if (t.meta.round) return t.meta.round + n;
    n += 1;
  }
  return n;
}

/** The last round this task's conversation may have without asking the user again. */
export const roundLimitOf = (task) => maxRounds() + (task.meta.extra_rounds || 0);

function roundLimitReached(prev, round, limit) {
  const peer = PRETTY[prev.to_agent];
  const wt = prev.meta.worktree && !prev.meta.worktree.closed;
  return [
    `Stopped by duet: this conversation with ${peer} has had ${round} rounds, which is the limit (${limit}). duet stops here so the two agents cannot keep going back and forth and use up tokens.`,
    `Do not continue it another way (no new ask_${prev.to_agent} task for the same work).`,
    `Now tell the user where things stand: what ${peer} did, what you agree on, what is still open${wt ? `, and that its changes are still unapplied in a worktree (task_apply or task_discard ${prev.id})` : ''}. Then ask the user whether to keep going.`,
    `Only if the user says to keep going, call task_followup again with user_approval set to the user's own words; that allows ${maxRounds()} more rounds.`,
  ].join('\n');
}

export const otherAgent = (a) => (a === 'codex' ? 'antigravity' : a === 'antigravity' ? 'codex' : null);

function titleFrom(prompt) {
  const first = prompt.trim().split('\n')[0];
  return first.length > 80 ? first.slice(0, 77) + '...' : first;
}

/**
 * Create a task for `to` and start it in the background.
 * opts: { from, to, prompt, cwd, title, allow_edits, isolate, model, effort, session_id, backend, parent_id, worktree }
 * isolate: work in a fresh git worktree of cwd, so nothing reaches the project until task_apply.
 */
export async function delegate(opts) {
  const h = hub();
  const to = opts.to;
  if (process.env.DUET_DELEGATED === '1') throw new Error(NO_HAND_ON);
  if (!AGENTS.includes(to)) throw new Error(`"to" must be one of: ${AGENTS.join(', ')}`);
  if (opts.from === to) throw new Error(`${to} cannot hand a task to itself.`);
  if (!opts.prompt?.trim()) throw new Error('prompt is empty');
  if (to === 'antigravity' && opts.backend && opts.backend !== 'cli' && opts.backend !== 'auto' && !(opts.native && opts.backend === 'desktop')) {
    throw new Error('This conversation used the legacy desktop backend. Start a new Antigravity CLI task to continue.');
  }
  if (to === 'antigravity' && !agyInstalled()) throw new Error(notInstalledMessage());
  // An explicit model/effort wins; otherwise use what the user chose for this side.
  if (opts.native) {
    if (opts.model || opts.effort || opts.isolate || opts.worktree) throw Error('Existing sessions use their original model, effort and workspace.');
    const source = inspectSession(to, opts.session_id, opts.cwd);
    opts = { ...opts, ...source };
    const previous = h.db.prepare("SELECT id FROM tasks WHERE to_agent=? AND json_extract(options,'$.session_id')=? AND status IN ('queued','running') LIMIT 1").get(to, source.session_id);
    if (previous && !TERMINAL.has(refresh(h.getTask(previous.id)).status)) throw Error('Session already in use by ' + previous.id);
    if (!opts.parent_id) {
      const last = h.db.prepare("SELECT id FROM tasks WHERE to_agent=? AND external_id=? AND status='done' ORDER BY created_at DESC LIMIT 1").get(to, source.session_id);
      if (last) {
        const prior = h.getTask(last.id);
        if (prior.meta.worktree) throw Error('Isolated task: use task_followup on ' + last.id);
        if (roundOf(prior) >= roundLimitOf(prior)) throw Error(roundLimitReached(prior, roundOf(prior), roundLimitOf(prior)) + ' Use task_followup on ' + last.id);
        opts.parent_id = prior.id;
        opts.round = roundOf(prior) + 1;
        opts.extra_rounds = prior.meta.extra_rounds;
      }
    }
  }
  const choice = getChoice(to);
  const model = opts.model && opts.model !== 'default' ? opts.model : (opts.model === 'default' ? null : choice?.model);
  const effort = opts.effort && opts.effort !== 'default' ? opts.effort : (opts.effort === 'default' ? null : choice?.effort);
  // A saved Codex session belongs to its owner. The CLI's new-thread catalog can
  // be older or narrower. The app-server checks the actual settings on resume.
  if (!(opts.native && to === 'codex')) validate(to, { model, effort });
  const isolated = Boolean(opts.isolate || opts.worktree ||
    (process.env.DUET_REVIEW_EDITS === '1' && opts.from === 'antigravity' && to === 'codex' && opts.allow_edits));
  if (opts.native && isolated) throw Error('Review mode requires a new isolated task for edits.');
  if (isolated && !opts.cwd && !opts.worktree) throw new Error('isolate needs cwd (a folder inside a git repository).');
  if (h.countOpen(to) >= MAX_OPEN_PER_AGENT) {
    throw new Error(`${to} already has ${MAX_OPEN_PER_AGENT} open duet tasks. Wait for one to finish (task_list) or cancel one.`);
  }
  let task = h.createTask({
    from: opts.from,
    to,
    title: opts.title || titleFrom(opts.prompt),
    prompt: opts.prompt,
    cwd: opts.cwd ? path.resolve(opts.cwd) : null,
    options: {
      allow_edits: Boolean(opts.allow_edits || isolated), // isolated work is safe to edit
      ...(isolated ? { isolate: true } : {}),
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(opts.native ? { native: true, store: opts.store } : {}),
      ...(opts.session_id ? { session_id: opts.session_id } : {}),
      ...(opts.backend ? { backend: opts.backend } : {}),
    },
    parentId: opts.parent_id || null,
  });
  // A follow-up continues the same conversation, so it lives in the same app project.
  const parent = opts.parent_id ? h.getTask(opts.parent_id) : null;
  const inherited = Object.fromEntries(['codex_project', 'ag_project'].filter((k) => parent?.meta[k]).map((k) => [k, parent.meta[k]]));
  task = h.updateTask(task.id, { meta: {
    ...inherited,
    round: opts.round || 1,
    ...(opts.extra_rounds ? { extra_rounds: opts.extra_rounds } : {}),
    ...(opts.more_rounds ? { more_rounds: opts.more_rounds } : {}),
  } });
  if (isolated) {
    try {
      const wt = opts.worktree || createWorktree(task.cwd, path.join(jobDir(task.id), 'worktree'));
      task = h.updateTask(task.id, { meta: { worktree: wt } });
    } catch (e) {
      h.updateTask(task.id, { status: 'failed', error: e.message });
      throw e;
    }
  }
  return startRunner(task, to === 'codex' ? '_run-codex' : '_run-agy');
}

/**
 * Continue the same Codex thread / Antigravity conversation as an earlier task.
 * After maxRounds() rounds an agent is stopped until the user agrees to go on; it then
 * passes the user's words as user_approval. Follow-ups the user starts (from 'user') are not limited.
 */
export async function followUp({ from, taskId, prompt, allow_edits, model, effort, user_approval }) {
  const prev = hub().getTask(taskId);
  if (prev?.options.native && prev.from_agent !== from && from !== 'user') throw Error('Follow up from the original sender.');
  if (!prev) throw new Error(`No task ${taskId}`);
  const open = refresh(prev);
  if (!TERMINAL.has(open.status)) throw new Error(`Task ${taskId} is still ${open.status}; wait for it before following up.`);
  if (!open.external_id) throw new Error(`Task ${taskId} has no ${prev.to_agent} session to continue.`);
  const wt = prev.meta.worktree;
  if (wt?.closed) throw new Error(`Task ${taskId}'s worktree was already ${wt.closed}. Start a new task instead.`);
  const round = roundOf(prev) + 1;
  let extra = prev.meta.extra_rounds || 0;
  let moreRounds = null;
  if (round > roundLimitOf(prev)) {
    const said = user_approval?.trim();
    if (from !== 'user' && !said) throw new Error(roundLimitReached(prev, round - 1, roundLimitOf(prev)));
    // Another full set of rounds from here.
    extra = round - 1;
    moreRounds = { after_round: round - 1, by: from === 'user' ? 'the user (duet CLI)' : 'the user, via the agent', user_said: said ? said.slice(0, 500) : null };
  }
  const inheritModel = prev.to_agent === 'codex' && perTaskCodexModel(from);
  return delegate({
    from,
    to: prev.to_agent,
    prompt,
    cwd: prev.cwd,
    title: `Follow-up: ${prev.title}`.slice(0, 80),
    allow_edits: allow_edits ?? prev.options.allow_edits,
    native: Boolean(prev.options.native),
    model: model ?? (!prev.options.native && inheritModel ? prev.options.model || prev.meta.model || 'default' : undefined),
    effort: effort ?? (!prev.options.native && inheritModel ? prev.options.effort || prev.meta.effort || 'default' : undefined),
    session_id: open.external_id,
    // Native sessions recheck the actual store on every follow-up.
    backend: open.meta.backend,
    parent_id: prev.id,
    ...(wt ? { worktree: wt } : {}), // a redo continues in the same worktree
    round,
    extra_rounds: extra,
    ...(moreRounds ? { more_rounds: moreRounds } : {}),
  });
}

function closeWorktree(wt, how) {
  for (const t of hub().tasksWithWorktree(wt.path)) {
    hub().updateTask(t.id, { meta: { worktree: { ...t.meta.worktree, closed: how } } });
  }
}

function openWorktreeOf(taskId) {
  const task = hub().getTask(taskId);
  if (!task) throw new Error(`No task ${taskId}`);
  const wt = task.meta.worktree;
  if (!wt) throw new Error(`Task ${taskId} did not run in an isolated worktree; its changes are already in ${task.cwd}.`);
  if (wt.closed) throw new Error(`Task ${taskId}'s worktree was already ${wt.closed}.`);
  const busy = hub().tasksWithWorktree(wt.path).map(refresh).find((t) => !TERMINAL.has(t.status));
  if (busy) throw new Error(`Task ${busy.id} is still working in this worktree; wait for it first.`);
  return wt;
}

/** Bring an isolated task's changes into the project and remove its worktree. */
export function applyTask(taskId) {
  const wt = openWorktreeOf(taskId);
  const r = applyWorktree(wt);
  closeWorktree(wt, r.empty ? 'discarded (it had no changes)' : 'applied');
  return r.empty ? `Task ${taskId} made no changes; nothing to apply. The worktree was removed.`
    : `Applied the changes from task ${taskId} to ${wt.root} (working tree only, nothing staged or committed). To undo exactly these changes: git -C "${wt.root}" apply -R "${r.patch}"`;
}

/** Drop an isolated task's changes and remove its worktree. */
export function discardTask(taskId) {
  const wt = openWorktreeOf(taskId);
  removeWorktree(wt);
  closeWorktree(wt, 'discarded');
  return `Discarded the changes from task ${taskId}; ${wt.root} was never touched.`;
}

export function refresh(task) {
  if (!task || TERMINAL.has(task.status)) return task;
  return refreshRunnerTask(task);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Poll until the task is finished or `seconds` pass. */
export async function waitFor(taskId, seconds = 0) {
  const deadline = Date.now() + Math.min(Math.max(0, seconds), MAX_WAIT_SECONDS) * 1000;
  let task = refresh(hub().getTask(taskId));
  if (!task) throw new Error(`No task ${taskId}`);
  while (!TERMINAL.has(task.status) && Date.now() < deadline) {
    await sleep(1500);
    task = refresh(hub().getTask(taskId));
  }
  return task;
}

export async function cancel(taskId) {
  const task = refresh(hub().getTask(taskId));
  if (!task) throw new Error(`No task ${taskId}`);
  if (TERMINAL.has(task.status)) return task;
  cancelRunnerTask(task);
  return waitFor(taskId, 8);
}

/** Where the user can open this task's conversation themselves. */
export function whereShown(task) {
  const m = task.meta || {};
  if (task.to_agent === 'codex') {
    if (m.backend === 'exec') return 'not in the Codex app (ran with codex exec)';
    if (m.backend === 'app-server') return `the Codex app${m.codex_project ? `, project "${m.codex_project.name}"` : ''}`;
    return null;
  }
  if (m.backend === 'app') return `the Antigravity app${m.ag_project ? `, project "${m.ag_project.name}"` : ''}`;
  if (task.options?.store === 'antigravity') return m.backend === 'desktop' ? 'Antigravity App (agentapi)' : 'Antigravity desktop store';
  if (m.backend === 'cli') return 'the Antigravity CLI (agy)';
  return null;
}

/** Elapsed wall-clock time and the last activity the client reported publicly. */
export function progressSummary(task, now = Date.now()) {
  const started = Date.parse(task.meta.started_at || task.created_at);
  const end = task.finished_at ? Date.parse(task.finished_at) : now;
  const seconds = Math.max(0, Math.floor((end - started) / 1000));
  const elapsed = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  const activity = task.meta.activity ? ` | ${task.meta.activity_at ?? task.updated_at} ${task.meta.activity}` : '';
  return `Elapsed: ${elapsed} | ${task.meta.steps || 0} completed steps${activity}`;
}

/** Human/agent-readable view of a task. */
export function describe(task, { full = true } = {}) {
  if (!task) return 'No such task.';
  const lines = [
    `Task ${task.id} — ${task.from_agent} → ${task.to_agent} — ${task.status.toUpperCase()}`,
    `Title: ${task.title}`,
    `Access: ${task.options.allow_edits ? 'may edit files' : 'read-only'}`,
  ];
  if (task.meta.backend === 'desktop' || (process.platform === 'win32' && task.options.store === 'antigravity')) lines[2] = 'Access: Antigravity desktop permissions. ' + (task.options.allow_edits ? 'Edits requested.' : 'Read-only requested in message.');
  if (task.meta.desktop_queue) {
    lines[2] = 'Access: existing desktop permissions. ' + (task.options.allow_edits ? 'Edits requested.' : 'Read-only requested in message.');
    lines.push('Desktop queue: ' + task.meta.desktop_queue);
  }
  if (task.cwd) lines.push(`Folder: ${task.cwd}`);
  if (!TERMINAL.has(task.status) && cancelRequested(task.id)) lines.push('Cancellation requested. Use task_wait to confirm the backend has stopped.');
  const wt = task.meta.worktree;
  if (wt) lines.push(`Worktree: ${wt.path} (${wt.closed || 'changes not applied yet: task_apply / task_followup / task_discard'})`);
  if (task.external_id) lines.push(`${task.to_agent === 'codex' ? 'Codex thread' : 'Antigravity conversation'}: ${task.external_id}`);
  const where = whereShown(task);
  if (where) lines.push(`Shown in: ${where}`);
  const effort = task.options.effort || task.meta.effort;
  if (task.meta.model || task.options.model) lines.push(`Model: ${task.options.model || task.meta.model}${effort ? `, thinking ${effort}` : ''}`);
  if (task.parent_id) lines.push(`Follows up: ${task.parent_id}`);
  const round = roundOf(task);
  const limit = roundLimitOf(task);
  lines.push(`Round: ${round} of ${limit} in this conversation${task.meta.more_rounds ? ` (the user allowed more after round ${task.meta.more_rounds.after_round})` : ''}`);
  lines.push(`Created: ${task.created_at}${task.finished_at ? `  Finished: ${task.finished_at}` : ''}`);
  lines.push(progressSummary(task));
  if (full && task.result) lines.push('', 'Result:', task.result);
  if (full && task.error) lines.push('', 'Error:', task.error);
  if (full && TERMINAL.has(task.status) && round >= limit) {
    lines.push('', `[duet] That was the last round allowed (${limit}). Do not send another task_followup now: report to the user where things stand and ask whether to keep going. Continue only if the user says so, passing their words as user_approval.`);
  }
  return lines.join('\n');
}
