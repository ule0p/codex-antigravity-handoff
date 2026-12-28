// The duet MCP server. The same server runs on both sides; `--as codex` or
// `--as antigravity` tells it who is calling, so "the other agent" is implied.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import manifest from '../package.json' with { type: 'json' };
import { hub, AGENTS, TERMINAL } from './hub.js';
import { delegate, followUp, waitFor, cancel, refresh, describe, progressSummary, otherAgent, applyTask, discardTask, maxRounds, MAX_WAIT_SECONDS } from './tasks.js';
import { inspectSession } from './native.js';
import { statusReport } from './status.js';
import { getChoice, setChoice, formatOptions, describeChoice, perTaskCodexModel } from './models.js';

const pretty = { codex: 'Codex', antigravity: 'Antigravity' };
export const askTool = (peer) => `ask_${peer}`;
export const modelsTool = (peer) => `${peer}_models`;
export const setModelTool = (peer) => `set_${peer}_model`;

function instructions(me, modelPerTask) {
  const peer = otherAgent(me);
  const modelInstructions = modelPerTask
    ? 'For every new Codex task, use the model and effort the user chose for that task. If either is missing, call codex_models, show the compatible options and wait for the user. Pass both values to ask_codex. A follow-up inherits the preceding round. Use set_codex_model only for an explicit request to change a saved default.'
    : `The first time, ${askTool(peer)} lists the models and thinking levels. Show them to the user, save their choice with ${setModelTool(peer)}, then call ${askTool(peer)} again. Use ${setModelTool(peer)} for later changes to their saved default and ${modelsTool(peer)} to show the options.`;
  return `Codex Antigravity Handoff connects you (${pretty[me]}) with ${pretty[peer]}, another coding agent on this machine.
- ${askTool(peer)}: whenever the user mentions ${pretty[peer]} ("let ${pretty[peer]} ...", "ask ${pretty[peer]}", "让 ${pretty[peer]}…", "交给 ${pretty[peer]}"), hand it the task with this tool. It works in the background in the folder you give, read-only unless you pass allow_edits. Returns a task_id at once; then call task_wait for the result. Do not drive ${pretty[peer]}'s CLI or app yourself.
- task_followup: continue the same ${pretty[peer]} session (it keeps its context), e.g. to discuss or challenge its answer over several rounds.
- For an existing native UUID use session_id in ${askTool(peer)}. Omit model, effort, isolate and cwd. Keep the original workspace and settings. For an occupied Codex thread the message goes to its desktop queue under that client’s permissions. Wait for the original reply. Do not resend. Never silently start a new thread.
- Models for NEW sessions only: ${modelInstructions}
- Review loops ("let ${pretty[peer]} write it, you review"): call ${askTool(peer)} with isolate: true. ${pretty[peer]} works in a separate git worktree and the result includes the diff. Review it; if it is not good, task_followup with what to change (same worktree, same session); when it is good, task_apply brings it into the project; task_discard drops it.
- Round limit: one conversation with ${pretty[peer]} (a task and its follow-ups) may have ${maxRounds()} rounds. Then duet refuses further task_followup: stop, tell the user where things stand and ask whether to keep going. Only if the user says so, call task_followup with user_approval set to their words. Never start a new task to get around the limit.
- task_wait / task_list / task_cancel: follow tasks you handed over. When a wait returns a new activity, relay it and the elapsed time before waiting again.
- send_message / read_inbox: short notes between the two agents, no task attached.
If your prompt starts with "[duet task <id>]", the task was handed to you: just do it; your final answer goes back automatically.`;
}

const text = (s) => ({ content: [{ type: 'text', text: s }] });
const fail = (s) => ({ content: [{ type: 'text', text: s }], isError: true });

/** Turn thrown errors into tool errors instead of protocol errors. */
const safe = (fn) => async (args, extra) => {
  try { return await fn(args, extra); } catch (e) { return fail(e.message); }
};

/** Wait with MCP progress notifications, so clients that support it keep the call alive. */
async function waitWithProgress(taskId, seconds, extra) {
  const token = extra?._meta?.progressToken;
  let n = 0;
  const timer = token !== undefined
    ? setInterval(() => {
      n += 1;
      const task = hub().getTask(taskId);
      if (task) extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: n, message: progressSummary(task) } }).catch(() => {});
    }, 10000)
    : null;
  try { return await waitFor(taskId, seconds); } finally { if (timer) clearInterval(timer); }
}

function afterWait(task, waited) {
  const body = describe(task);
  if (TERMINAL.has(task.status)) return text(body);
  return text(`${body}\n\nStill ${task.status}${waited ? ` after ${waited}s` : ''}. Call task_wait with task_id="${task.id}" again to keep waiting.`);
}

const allowEdits = (peer) => z.boolean().optional()
  .describe(`Let ${pretty[peer]} change files in cwd. Default false (read-only). Only set true when the user asked for changes.`);

export function buildServer(me) {
  if (!AGENTS.includes(me)) throw new Error(`--as must be one of: ${AGENTS.join(', ')}`);
  const peer = otherAgent(me);
  const modelPerTask = perTaskCodexModel(me);
  const server = new McpServer({ name: manifest.name, version: manifest.version }, { instructions: instructions(me, modelPerTask) });
  const readOnly = { readOnlyHint: true, openWorldHint: false };

  server.registerTool('session_info', {
    description: 'Check a local peer session UUID, workspace and model without starting a turn.',
    inputSchema: { session_id: z.string().uuid(), cwd: z.string().optional() },
    annotations: readOnly,
  }, safe(async (a) => text(JSON.stringify(inspectSession(peer, a.session_id, a.cwd)))));

  server.registerTool(askTool(peer), {
    title: `Ask ${pretty[peer]} to do something`,
    description: `Use whenever the user wants ${pretty[peer]} involved (让 ${pretty[peer]}…, 交给 ${pretty[peer]}, 问问 ${pretty[peer]}): reviews, second opinions, parallel work. Starts the task in ${pretty[peer]} in the background, in its own session, and returns a task_id right away. Then call task_wait for the result, and task_followup to keep discussing in the same session. ${peer === 'codex' ? 'The Codex app-server returns a thread ID.' : 'The Antigravity CLI returns a conversation ID.'}`,
    inputSchema: {
      session_id: z.string().uuid().optional().describe('Existing native UUID. Inherit workspace, model and effort. No overrides or isolation.'),
      prompt: z.string().describe(`Full instructions for ${pretty[peer]}. It cannot see your conversation, so include the context it needs.`),
      cwd: z.string().optional().describe(`Absolute path of the project folder to work in. Strongly recommended: the session is placed in the ${pretty[peer]} app's project for this folder (created if missing).`),
      allow_edits: allowEdits(peer),
      isolate: z.boolean().optional().describe(`Work in a separate git worktree of cwd (implies allow_edits): the project is not touched until you review the diff and call task_apply. Use for "${pretty[peer]} writes, you review" loops. cwd must be inside a git repository with at least one commit.`),
      title: z.string().optional().describe('Short title for the task list.'),
      model: z.string().optional().describe(modelPerTask ? 'Model selected by the user for this new task (see codex_models).' : `One-off override of the saved ${pretty[peer]} model.`),
      effort: z.string().optional().describe(modelPerTask ? 'Reasoning effort selected by the user for this new task.' : 'One-off thinking level override.'),
      wait_seconds: z.number().int().min(0).max(MAX_WAIT_SECONDS).optional().describe('Wait this long for the result before returning (default 0).'),
    },
  }, safe(async (a, extra) => {
    if (a.session_id) {
      const task = await delegate({ ...a, from: me, to: peer, native: true });
      return afterWait(a.wait_seconds ? await waitWithProgress(task.id, a.wait_seconds, extra) : task, a.wait_seconds);
    }
    if (modelPerTask && (!a.model?.trim() || !a.effort?.trim())) {
      return text(`NOT STARTED. Ask the user for the missing choice for this task and wait for their reply. Pass their model and effort directly to ask_codex.\n\n${formatOptions(peer)}`);
    }
    if (!modelPerTask && !getChoice(peer)) {
      if (!a.model && !a.effort) {
        return text([
          `NOT STARTED. This is the first task for ${pretty[peer]}, so the user picks its model and thinking level first.`,
          `Show the user the options below (in their language), ask which model and thinking level to use (or "default"),`,
          `save it with ${setModelTool(peer)}, then call ${askTool(peer)} again with the same task.`,
          '',
          formatOptions(peer),
        ].join('\n'));
      }
      setChoice(peer, { model: a.model, effort: a.effort }); // the first explicit choice becomes the default
    }
    const task = await delegate({ from: me, to: peer, prompt: a.prompt, cwd: a.cwd, title: a.title, allow_edits: a.allow_edits, isolate: a.isolate, model: a.model, effort: a.effort });
    const done = a.wait_seconds ? await waitWithProgress(task.id, a.wait_seconds, extra) : task;
    return afterWait(done, a.wait_seconds);
  }));

  server.registerTool('task_wait', {
    title: 'Wait for a task',
    description: 'Get a task\'s status and result, waiting up to wait_seconds for it to finish. Call again if it is still running.',
    inputSchema: {
      task_id: z.string(),
      wait_seconds: z.number().int().min(0).max(MAX_WAIT_SECONDS).optional().describe('Default 30. Returns elapsed time and the latest reported activity.'),
    },
    annotations: readOnly,
  }, safe(async (a, extra) => {
    const secs = a.wait_seconds ?? 30;
    return afterWait(await waitWithProgress(a.task_id, secs, extra), secs);
  }));

  server.registerTool('task_followup', {
    title: 'Continue a finished task',
    description: `Send more instructions in the same ${peer === 'codex' ? 'Codex thread' : 'Antigravity conversation'} as a finished task, so ${pretty[peer]} keeps its context. Use it to discuss, challenge or refine its answer. Returns a new task_id. A conversation may have ${maxRounds()} rounds; after that duet stops it until the user agrees to go on.`,
    inputSchema: {
      task_id: z.string().describe('The earlier task to continue.'),
      prompt: z.string(),
      user_approval: z.string().optional().describe('Only after duet stopped this conversation at its round limit, you told the user, and the user said to keep going: the user\'s own words. Never fill this in without asking the user.'),
      allow_edits: z.boolean().optional().describe('Default: same as the earlier task.'),
      model: z.string().optional().describe(modelPerTask ? 'Inherits the preceding round unless the user requests a change.' : 'One-off model override.'),
      effort: z.string().optional().describe(modelPerTask ? 'Inherits the preceding round unless the user requests a change.' : 'One-off thinking level override.'),
      wait_seconds: z.number().int().min(0).max(MAX_WAIT_SECONDS).optional(),
    },
  }, safe(async (a, extra) => {
    const task = await followUp({ from: me, taskId: a.task_id, prompt: a.prompt, allow_edits: a.allow_edits, model: a.model, effort: a.effort, user_approval: a.user_approval });
    const done = a.wait_seconds ? await waitWithProgress(task.id, a.wait_seconds, extra) : task;
    return afterWait(done, a.wait_seconds);
  }));

  server.registerTool(modelsTool(peer), {
    title: `List ${pretty[peer]}'s models`,
    description: `Show the models and thinking levels ${pretty[peer]} can use, and which one the user chose. Use it when the user asks what is available or wants to switch.`,
    inputSchema: {},
    annotations: readOnly,
  }, safe(async () => text(formatOptions(peer))));

  server.registerTool(setModelTool(peer), {
    title: `Choose ${pretty[peer]}'s model`,
    description: `Save the model and thinking level the user chose for ${pretty[peer]}; all later tasks (and follow-ups) use it. Call it when the user picks or switches ("换成 …", "思考等级调高/调低"). model "default" = ${pretty[peer]}'s own default.`,
    inputSchema: {
      model: z.string().describe(`Model id from ${modelsTool(peer)}, or "default".`),
      effort: z.string().optional().describe('Thinking level, e.g. low, medium, high, xhigh, max; omit or "default" for the model\'s default.'),
    },
  }, safe(async (a) => {
    setChoice(peer, { model: a.model, effort: a.effort });
    return text(`Saved. ${pretty[peer]} will now use: ${describeChoice(peer)}.`);
  }));

  server.registerTool('task_apply', {
    title: 'Accept an isolated task\'s changes',
    description: 'After reviewing the diff of a task run with isolate: true (or any of its follow-ups), apply its changes to the project folder and remove the worktree. Nothing is staged or committed.',
    inputSchema: { task_id: z.string() },
  }, safe(async (a) => text(applyTask(a.task_id))));

  server.registerTool('task_discard', {
    title: 'Drop an isolated task\'s changes',
    description: 'Throw away the worktree of a task run with isolate: true; the project folder was never touched.',
    inputSchema: { task_id: z.string() },
  }, safe(async (a) => text(discardTask(a.task_id))));

  server.registerTool('task_list', {
    title: 'List duet tasks',
    description: `List tasks. box="outbox" = tasks you gave ${pretty[peer]}; "inbox" = tasks ${pretty[peer]} gave you.`,
    inputSchema: {
      box: z.enum(['outbox', 'inbox', 'all']).optional().describe('Default all.'),
      status: z.enum(['open', 'queued', 'running', 'done', 'failed', 'cancelled']).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    },
    annotations: readOnly,
  }, safe(async (a) => {
    const box = a.box || 'all';
    const filter = box === 'outbox' ? { from: me } : box === 'inbox' ? { to: me } : {};
    const tasks = hub().listTasks({ ...filter, status: a.status, limit: a.limit || 20 }).map(refresh);
    if (!tasks.length) return text('No tasks.');
    return text(tasks.map((t) => `${t.id}  ${t.from_agent}→${t.to_agent}  ${t.status.padEnd(9)}  ${t.created_at.slice(0, 16)}  ${t.title}`).join('\n'));
  }));

  server.registerTool('task_cancel', {
    title: 'Cancel a task',
    description: 'Stop a running task you handed over.',
    inputSchema: { task_id: z.string() },
  }, safe(async (a) => text(describe(await cancel(a.task_id), { full: false }))));

  server.registerTool('send_message', {
    title: `Send a note to ${pretty[peer]}`,
    description: `Leave a short message in ${pretty[peer]}'s duet inbox (it reads it with read_inbox). For work you want done, use ${askTool(peer)} instead.`,
    inputSchema: {
      body: z.string(),
      thread: z.string().optional().describe('Optional topic or task id to group messages.'),
    },
  }, safe(async (a) => {
    const m = hub().addMessage({ from: me, to: peer, body: a.body, thread: a.thread });
    return text(`Sent message #${m.id} to ${pretty[peer]}.`);
  }));

  server.registerTool('read_inbox', {
    title: 'Read your duet inbox',
    description: `Read messages ${pretty[peer]} (or the user via the duet CLI) left for you. Marks them read.`,
    inputSchema: {
      include_read: z.boolean().optional(),
      limit: z.number().int().min(1).max(100).optional(),
    },
  }, safe(async (a) => {
    const rows = hub().inbox(me, { unreadOnly: !a.include_read, markRead: true, limit: a.limit || 20 });
    if (!rows.length) return text('No new messages.');
    return text(rows.map((m) => `#${m.id} from ${m.from_agent} at ${m.created_at.slice(0, 16)}${m.thread ? ` [${m.thread}]` : ''}:\n${m.body}`).join('\n\n'));
  }));

  server.registerTool('bridge_status', {
    title: 'Codex Antigravity Handoff status',
    description: 'Check that Codex and Antigravity are usable, and count open tasks and unread messages.',
    inputSchema: {},
    annotations: readOnly,
  }, safe(async () => text(await statusReport({ me }))));

  return server;
}

export async function runMcpServer(me) {
  await buildServer(me).connect(new StdioServerTransport());
}
