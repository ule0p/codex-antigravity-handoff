// Run and resume Google Antigravity tasks through its official headless CLI.
import { inspectSession } from './native.js';
import { sendDesktop } from './desktop-ag.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { which, localAppData, programArgs } from './paths.js';
import { hub } from './hub.js';
import { jobDir, workDir, delegatedEnv, runJsonl, tail, beginChanges, finishChanges, cancelledBeforeStart } from './runner.js';

const execFileP = promisify(execFile);
const NAMES = { codex: 'Codex', user: 'the user' };

export const AGY_INSTALL = 'https://antigravity.google/docs/cli/getting-started/';

export function agyBin() {
  return process.env.DUET_AGY_BIN || which('agy') || (process.platform === 'win32'
    ? path.join(localAppData(), 'agy', 'bin', 'agy.exe')
    : path.join(process.env.HOME || os.homedir(), '.local', 'bin', 'agy'));
}

export const agyInstalled = () => fs.existsSync(agyBin());

export async function agyVersion() {
  try {
    const { stdout } = await execFileP(...programArgs(agyBin(), ['--version']), { timeout: 8000, windowsHide: true });
    return stdout.trim().split('\n')[0];
  } catch { return null; }
}

export function notInstalledMessage() {
  return `The Antigravity CLI (agy) is not installed. Install it from ${AGY_INSTALL} and run agy once to sign in.`;
}

function frame(task) {
  const from = NAMES[task.from_agent] || task.from_agent;
  return [
    `[duet task ${task.id}] This task was handed to you by ${from} through Codex Antigravity Handoff.`,
    task.options.allow_edits ? '' : 'This is a read-only task. Use file-reading tools within the project.',
    task.prompt,
    `Your final answer is returned to ${from}. Report your findings, changes, checks, and any outstanding work.`,
  ].filter(Boolean).join('\n\n');
}

/** Build the agy argv for a task. Exported for tests. */
export function buildAgyArgs(task) {
  const opts = task.options || {};
  const prompt = opts.session_id ? task.prompt : frame(task);
  const args = ['-p', prompt, '--output-format', 'stream-json', '--mode', opts.allow_edits ? 'auto' : 'plan'];
  if (opts.native && opts.store === 'antigravity') args.push('--app_data_dir=antigravity');
  if (opts.model) args.push('--model', opts.model);
  if (opts.effort && !opts.native) args.push('--effort', opts.effort);
  if (opts.session_id) args.push('--conversation', opts.session_id);
  return args;
}

// Real agy 1.5 output: {"event":"init","conversation_id":…,"init":{…}},
// {"event":"step_update","step_update":{state, step_type, text_delta, …}},
// {"event":"result","result":{conversation_id, status, response, error, usage}}.
// Flat payloads are accepted too, in case the format changes.
const kindOf = (ev) => ev.event || ev.type;
const payload = (ev) => (ev[kindOf(ev)] && typeof ev[kindOf(ev)] === 'object' ? ev[kindOf(ev)] : ev);

export async function runAgyTask(taskId) {
  const task = hub().getTask(taskId);
  if (!task) throw new Error(`No task ${taskId}`);
  if (!agyInstalled()) throw new Error(notInstalledMessage());
  if (process.platform === 'win32' && task.options.native && task.options.store === 'antigravity') return sendDesktop(task);
  return runAgyCliTask(task);
}

// Retry only a pre-flight failure with explicit proof that no turn was sent.
export function retryEligibility(result, started, attempt) {
  return attempt < 2 && !started && result?.status === 'ERROR' &&
    result.conversation_id === '' && result.num_turns === 0 &&
    result.usage?.total_tokens === 0 && /^Eligibility check failed: .*: (?:unexpected )?EOF$/.test(result.error);
}

async function runAgyCliTask(task, attempt = 0) {
  const h = hub();
  const taskId = task.id;
  const dir = jobDir(taskId);
  let final = null;
  let streamed = '';
  let steps = 0;
  let wrongId = false;
  let haveId = Boolean(task.external_id);
  const tracker = beginChanges(task);

  if (cancelledBeforeStart(taskId) || h.getTask(taskId).status === 'cancelled') return;
  if (task.options.native) {
    const info = inspectSession('antigravity', task.options.session_id, task.cwd);
    if (info.store !== task.options.store || info.model !== task.options.model)
      throw Error('Session changed before delivery. Inspect again.');
  }
  const { code, stderr, spawnError, stopped } = await runJsonl(agyBin(), buildAgyArgs(task), {
    taskId,
    cwd: workDir(task),
    env: delegatedEnv(),
    eventsFile: path.join(dir, 'events.jsonl'),
    onSpawn: (pid) => h.updateTask(taskId, { meta: { child_pid: pid, runner_pid: process.pid, backend: 'cli', mode: task.options.allow_edits ? 'auto' : 'plan', model: task.options.model || 'default', bin: agyBin() } }),
    onEvent: (ev) => {
      const body = payload(ev);
      const id = ev.conversation_id || body.conversation_id;
      if (id && task.options.native && id !== task.options.session_id) wrongId = true;
      if (id && !haveId) { haveId = true; h.updateTask(taskId, { external_id: id }); }
      if (kindOf(ev) === 'result') { final = body; return; }
      if (kindOf(ev) === 'step_update') {
        if (body.step_type === 'agent_response' && body.text_delta) streamed += body.text_delta;
        if (body.state === 'DONE') {
          steps += 1;
          const labels = { user_input: 'Antigravity received the task', agent_response: 'Antigravity drafted a response', run_command: 'Command finished', tool_call: 'Tool call finished', file_change: 'File edit finished' };
          h.recordActivity(taskId, steps, labels[body.step_type]);
        }
      }
    },
  });

  if (stopped || h.getTask(taskId).status === 'cancelled') return;
  if (task.options.native && retryEligibility(final, haveId || steps || streamed || wrongId, attempt)) {
    h.recordActivity(taskId, 0, 'Retrying Google eligibility check before message delivery');
    await new Promise(resolve => setTimeout(resolve, 1500 * (attempt + 1)));
    return runAgyCliTask(task, attempt + 1);
  }
  // Headless mode soft-denies actions its policy does not allow and notes them on stderr.
  const denied = (final?.denied_actions || []).map((a) => a.display_name || a.action).filter(Boolean);
  const notices = [...denied, ...stderr.split('\n').filter((l) => /denied|not allowed|permission/i.test(l))].slice(-10).join('\n');
  const response = (final?.response || streamed).trim();
  const blocked = !final?.response?.trim() && Boolean(notices);
  if (task.options.native && (wrongId || (code === 0 && !haveId))) throw Error('Native ID could not be verified. Inspect session before retrying.');
  const ok = code === 0 && !spawnError && !blocked && (final ? final.status === 'SUCCESS' : Boolean(response));
  const changes = finishChanges(task, tracker);
  if (ok) {
    h.updateTask(taskId, {
      status: 'done',
      result: (response || '(Antigravity finished without a final message.)') + (notices ? `\n\n[Antigravity blocked some actions under its ${task.options.allow_edits ? 'auto' : 'plan (read-only)'} policy:]\n${notices}` : '') + changes,
      meta: { steps, exit_code: code, usage: final?.usage },
    });
  } else {
    const err = spawnError ? `Could not start agy (${agyBin()}): ${spawnError}` : final?.error || (blocked ? `Antigravity could not complete the task under its current permissions: ${notices}` : `Antigravity returned no successful final result (status ${final?.status || 'missing'}).`);
    const authHint = /not logged in|unauthenticated|sign.in required/i.test(stderr + (final?.error || '')) ? '\n\nRun `agy` once in a terminal to sign in.' : '';
    h.updateTask(taskId, {
      status: 'failed',
      result: (response || '') + changes || null,
      error: ([err, stderr.trim() && `stderr:\n${tail(stderr)}`].filter(Boolean).join('\n\n') || `agy exited with code ${code}`) + authHint,
      meta: { steps, exit_code: code },
    });
  }
}
