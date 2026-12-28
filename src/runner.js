// Shared plumbing for running an agent CLI (codex / agy) in a detached
// background process, so a long job survives the MCP call that started it.
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { paths, ensureDir, programArgs, CLI_PATH } from './paths.js';
import { hub } from './hub.js';
import { snapshot, changesSince, worktreeChanges } from './git.js';

export function jobDir(taskId) {
  return ensureDir(path.join(paths.jobsDir, taskId));
}

/** Where the agent works: its isolated worktree, the task's folder, or an empty scratch folder. */
export function workDir(task) {
  const wt = task.meta?.worktree;
  if (wt) {
    // Never fall back to the project folder: an isolated task must not touch it.
    if (wt.closed) throw new Error(`This task's worktree was already ${wt.closed}.`);
    if (!fs.existsSync(wt.cwd)) throw new Error(`This task's isolated worktree is missing (${wt.cwd}); refusing to run in the project folder instead.`);
    return wt.cwd;
  }
  if (task.cwd && fs.existsSync(task.cwd)) return task.cwd;
  if (task.options?.native) throw Error('Native workspace no longer exists.');
  return ensureDir(path.join(jobDir(task.id), 'work'));
}

// ---- change tracking (edit tasks only) ---------------------------------------

const INLINE_DIFF_LIMIT = 15000;

/**
 * Call before the agent runs. Returns what finishChanges needs. Read-only tasks are
 * only tracked with `always` (for an agent that cannot be stopped from editing).
 */
export function beginChanges(task, { always = false } = {}) {
  if (!task.options.allow_edits && !always) return null;
  if (task.meta.worktree) return { worktree: task.meta.worktree };
  try { return { snap: snapshot(workDir(task)) }; } catch { return { snap: null }; }
}

/** Call after the agent ran. Saves the diff and returns a block to append to the result. */
export function finishChanges(task, tracker) {
  if (!tracker) return '';
  const readOnly = !task.options.allow_edits;
  let changes;
  try {
    if (tracker.worktree) changes = worktreeChanges(tracker.worktree);
    else if (tracker.snap) changes = changesSince(tracker.snap);
    else if (readOnly) return '';
    else return '\n\n---\n[duet] This folder is not a git repository (or has no commits), so duet could not list the changes; rely on the report above.';
  } catch (e) {
    return readOnly ? '' : `\n\n---\n[duet] Could not collect the changes: ${e.message}`;
  }
  const where = tracker.worktree
    ? `in an isolated worktree, NOT yet applied to ${tracker.worktree.root}`
    : `already in ${tracker.snap.root}`;
  if (!changes.diff.trim()) return readOnly ? '' : `\n\n---\n[duet] No file changes (${where}).`;
  const file = path.join(jobDir(task.id), 'changes.diff');
  fs.writeFileSync(file, changes.diff);
  const lines = [
    '', '', '---',
    readOnly
      ? `[duet] WARNING: this was a read-only task, but these files changed while it ran (${where}):`
      : `[duet] Files changed by this task (${where}):`,
    ...changes.files.map((f) => `  ${f}`),
    `Full diff: ${file}`,
  ];
  if (readOnly && tracker.snap) lines.push(`To undo exactly these changes: git -C "${tracker.snap.root}" apply -R "${file}"`);
  if (changes.diff.length <= INLINE_DIFF_LIMIT) lines.push('```diff', changes.diff.trimEnd(), '```');
  else lines.push(`(The diff is ${Math.round(changes.diff.length / 1024)} KB; read the file above to review it.)`);
  if (!readOnly) {
    lines.push(tracker.worktree
      ? `Next: review it, then task_apply to bring it into the project, task_followup to ask for a redo, or task_discard to drop it.`
      : 'Next: review it; use task_followup to ask for changes.');
  }
  return lines.join('\n');
}

export function isAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/**
 * Environment for a delegated agent. DUET_DELEGATED tells any duet MCP server
 * started inside it to refuse handing work on, so two agents can't ping-pong.
 */
export function delegatedEnv() {
  return { ...process.env, DUET_DELEGATED: '1' };
}

/** Launch `duet <subcommand> <task id>` detached. Returns immediately. */
export function startRunner(task, subcommand) {
  const dir = jobDir(task.id);
  const log = fs.openSync(path.join(dir, 'runner.log'), 'a');
  let child;
  try {
    child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', CLI_PATH, subcommand, task.id], {
      detached: true, windowsHide: true, stdio: ['ignore', log, log], env: process.env,
    });
  } catch (err) {
    return hub().updateTask(task.id, { status: 'failed', error: err.message });
  } finally { fs.closeSync(log); }
  child.once('error', (err) => hub().updateTask(task.id, { status: 'failed', error: err.message }));
  child.unref();
  hub().db.prepare(`UPDATE tasks SET status='running', updated_at=?, meta=json_set(meta,
    '$.runner_pid', ?, '$.cancel_via', 'request-file', '$.started_at', ?) WHERE id=? AND status='queued'`)
    .run(new Date().toISOString(), child.pid ?? null, new Date().toISOString(), task.id);
  return hub().getTask(task.id);
}

/** Mark a task failed if its runner died without reporting (crash, reboot, kill -9). */
export function refreshRunnerTask(task) {
  if (task.status !== 'running') return task;
  const pid = task.meta.runner_pid;
  if (!pid) {
    // Started by duet 0.1 (which drove the Antigravity app directly); nothing will ever finish it.
    return hub().updateTask(task.id, { status: 'failed', error: 'Started by an older duet version that is no longer supported. Run the task again.' });
  }
  if (!isAlive(pid)) {
    const latest = hub().getTask(task.id); // it may have finished in the meantime
    if (latest.status !== 'running') return latest;
    return hub().updateTask(task.id, { status: 'failed', error: `The runner exited without reporting a result. See ${path.join(jobDir(task.id), 'runner.log')}` });
  }
  return task;
}

export function cancelRunnerTask(task) {
  if (task.status === 'running' && !task.meta.cancel_via) {
    if (process.platform === 'win32') {
      throw new Error('This task was started by an older duet runner. Stop it in the original client before closing its worktree.');
    }
    // Runners started before the request-file protocol still listen for SIGTERM on POSIX.
    hub().updateTask(task.id, { status: 'cancelled', error: 'Cancelled.' });
    for (const pid of [task.meta.runner_pid, task.meta.child_pid]) {
      if (isAlive(pid)) { try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ } }
    }
    return;
  }
  // A Windows SIGTERM kills Node without running its signal handlers. A durable
  // request also covers cancellation before a thread ID or child PID is available.
  fs.writeFileSync(path.join(jobDir(task.id), 'cancel.requested'), '');
}

export const cancelRequested = (id) => fs.existsSync(path.join(paths.jobsDir, id, 'cancel.requested'));

export function cancelledBeforeStart(id) {
  if (!cancelRequested(id)) return false;
  hub().updateTask(id, { status: 'cancelled', error: 'Cancelled before execution.' });
  return true;
}

// Arm this after the backend has actually accepted the turn. The task stays
// open until its owner acknowledges the interrupt, or explicitly reports failure.
export function watchCancellation(id, interrupt) {
  let stopping;
  const stop = () => {
    stopping ??= Promise.resolve().then(interrupt).then(
      () => hub().updateTask(id, { status: 'cancelled', error: 'Cancelled.' }),
      (err) => hub().updateTask(id, { status: 'failed', error: 'Could not confirm cancellation: ' + err.message }),
    );
  };
  const check = () => { if (cancelRequested(id)) stop(); };
  const timer = setInterval(check, 200);
  timer.unref();
  process.once('SIGTERM', stop);
  check();
  return async () => {
    clearInterval(timer);
    process.removeListener('SIGTERM', stop);
    if (stopping) await stopping;
    return Boolean(stopping);
  };
}

/**
 * Run a CLI that prints JSON lines on stdout. Every parsed line goes to onEvent and
 * is appended to events.jsonl. Resolves with the exit code and the stderr tail.
 */
export function runJsonl(bin, args, { taskId, cwd, input = null, env, eventsFile, onEvent, onSpawn }) {
  return new Promise((resolve) => {
    const events = fs.createWriteStream(eventsFile, { flags: 'a' });
    let child;
    try {
      child = spawn(...programArgs(bin, args), { cwd, env, windowsHide: true, stdio: [input === null ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    } catch (e) {
      events.end();
      resolve({ code: -1, stderr: '', spawnError: e.message });
      return;
    }
    if (child.pid) onSpawn?.(child.pid);
    if (input !== null) {
      child.stdin.on('error', () => {}); // a startup failure is reported on the child
      child.stdin.end(input);
    }
    const closed = new Promise((done) => child.once('close', done));
    const unwatch = child.pid && watchCancellation(taskId, async () => {
      if (child.exitCode === null && child.signalCode === null) {
        if (process.platform === 'win32') {
          const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
          await promisify(execFile)(taskkill, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 });
        } else { child.kill('SIGTERM'); }
      }
      await closed;
    });

    let buf = '';
    let stderr = '';
    let spawnError = null;
    const flush = (line) => {
      line = line.trim();
      if (!line) return;
      events.write(line + '\n');
      let ev;
      try { ev = JSON.parse(line); } catch { return; }
      try { onEvent?.(ev); } catch { /* a bad event must not kill the run */ }
    };
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) { flush(buf.slice(0, nl)); buf = buf.slice(nl + 1); }
    });
    child.stderr.setEncoding('utf8').on('data', (c) => { stderr = (stderr + c).slice(-8000); });
    child.on('error', (e) => { spawnError = e.message; });
    child.on('close', async (code) => {
      flush(buf);
      events.end();
      resolve({ code: spawnError ? -1 : code, stderr, spawnError, stopped: unwatch && await unwatch() });
    });
  });
}

export const tail = (s, n = 15) => s.trim().split('\n').slice(-n).join('\n');
