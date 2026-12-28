// Install / uninstall the bridge, and write synced config to disk.
// Everything here is regenerated from state.json, so re-running is always safe.
import fs from 'node:fs';
import path from 'node:path';
import manifest from '../package.json' with { type: 'json' };
import { paths, ensureDir, nodeBin, which, CLI_PATH, codexBin, PROJECT_ROOT } from './paths.js';
import { loadState, saveState } from './state.js';
import { writeManagedServers } from './codex-config.js';

const PLUGIN_MARKER = '.duet-managed';
const SKILL_MARKER = '.duet-synced';
const MD_BEGIN = '<!-- >>> duet managed block: written by `duet install` / `duet sync`, removed by `duet uninstall` (do not edit inside) >>> -->';
const MD_BEGIN_RE = /<!-- >>> duet[^\n]*-->/;
const MD_END = '<!-- <<< duet <<< -->';
const RULE_CAP = 24 * 1024;
const NODE_ARGS = ['--disable-warning=ExperimentalWarning'];

function runtimeEnv() {
  const env = {};
  const data = process.env.HANDOFF_HOME || process.env.DUET_HOME;
  if (data) env.HANDOFF_HOME = path.resolve(data);
  if (process.platform === 'win32') {
    const git = process.env.DUET_GIT_BIN || which('git');
    if (git) env.DUET_GIT_BIN = git;
    const app = codexBin();
    if (path.isAbsolute(app) && !process.env.DUET_CODEX_BIN) env.DUET_CODEX_DESKTOP_HINT = app;
  }
  for (const key of ['DUET_CODEX_BIN', 'DUET_AGY_BIN', 'DUET_CODEX_MODEL', 'DUET_CODEX_BACKEND']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

export function bridgeCodexDef() {
  return {
    command: nodeBin(),
    args: [...NODE_ARGS, CLI_PATH, 'mcp', '--as', 'codex'],
    startup_timeout_sec: 20,
    tool_timeout_sec: 900,
    env: runtimeEnv(),
  };
}

export function bridgeAntigravityDef(reviewEdits = false, modelPerTask = false) {
  return {
    command: nodeBin(),
    args: [...NODE_ARGS, CLI_PATH, 'mcp', '--as', 'antigravity'],
    ...(reviewEdits || modelPerTask ? { tools: {
      ask_codex: { eager: true }, session_info: { eager: true }, task_wait: { eager: true },
      task_followup: { eager: true }, task_apply: { eager: true },
      ...(modelPerTask ? { codex_models: { eager: true } } : {}),
    } } : {}),
    env: {
      ...runtimeEnv(),
      ...(process.platform === 'win32' ? {} : { PATH: process.env.PATH || '/usr/bin:/bin' }),
      ...(reviewEdits ? { DUET_REVIEW_EDITS: '1' } : {}),
      ...(modelPerTask ? { DUET_CODEX_MODEL_PER_TASK: '1' } : {}),
    },
  };
}

const BRIDGE_RULE = `---
trigger: always_on
---

# duet: Codex bridge

You are connected to OpenAI Codex, another coding agent on this machine, through the duet MCP tools
(server \`duet_bridge\`). The user does not need to say "duet".

- Whenever the user mentions Codex in any way ("让 Codex…", "问问 Codex", "交给 Codex", "用 Codex 审查/写/查…",
  "let Codex…"), use the \`ask_codex\` tool with the project folder as \`cwd\`, then \`task_wait\` for the result.
  Do not run the \`codex\` command-line tool yourself: it may be an outdated version, and its result is not tracked.
- Codex works read-only by default. Pass \`allow_edits: true\` only when the user asked for changes.
- The task appears as its own thread in the Codex app, in the project of \`cwd\` (created if missing), so the user
  can open it there, watch it and continue it. Tell the user so when you hand something over.
- Models: the first \`ask_codex\` lists Codex's models and thinking levels instead of starting. Show them to the
  user, let the user choose, save it with \`set_codex_model\`, then ask again. When the user wants another model or
  thinking level later ("换成 gpt-6.2-sol", "思考等级调高"), call \`set_codex_model\`; \`codex_models\` lists them.
- To discuss or challenge Codex's answer, use \`task_followup\` on the finished task: it continues the same
  Codex session, so Codex keeps its context. Report the outcome of the discussion to the user.
- "Codex writes, you review" (让 Codex 写/改，你来审查): call \`ask_codex\` with \`isolate: true\`. Codex works in a
  separate git worktree and the result includes the diff. Review it yourself; if it is not good, send concrete
  changes with \`task_followup\` (same worktree, Codex redoes it); repeat until it is good, then \`task_apply\`
  brings it into the project (or \`task_discard\` drops it). Tell the user what you accepted and why.
- Round limit: one conversation with Codex (a task and its follow-ups) may have a few rounds (10 by default).
  Then duet refuses more \`task_followup\`: stop, tell the user where things stand and ask whether to keep going.
  Only if the user says so, call \`task_followup\` with \`user_approval\` set to the user's words. Never start a
  new task to get around the limit.
- If a prompt starts with \`[duet task <id>]\`, Codex handed that task to you: do it; your final answer is
  returned to Codex automatically. Never hand such a task back to Codex.
- \`read_inbox\` shows notes Codex left for you; \`send_message\` leaves one for Codex.
`;

const NATIVE_RULE = '原生桌面会话沿用客户端权限，只读要求通过消息明确传达。Antigravity 桌面消息通过 Duet desktop inbox 发送。用户提供已有会话 ID 时，把原生 UUID 作为 session_id 传给对方的 ask 工具。省略 cwd、model、effort 和 isolate，沿用原工作区及上次模型和思考强度。选模型的规则仅用于新会话。后续使用 task_followup。Codex 被占用时桥接自动投递到原桌面队列，沿用桌面权限，等待结果，不重复发送。用户在原窗口的纠正优先。失败时报告原因，不要新开会话替代。';
const CODEX_RULE = `## duet: Antigravity bridge

You are connected to Google Antigravity, another coding agent on this machine, through the duet MCP tools.
The user does not need to say "duet".

- Whenever the user mentions Antigravity in any way ("让 Antigravity…", "问问 Antigravity", "交给 Antigravity",
  "let Antigravity…"), use the \`ask_antigravity\` tool with the project folder as \`cwd\`, then \`task_wait\` for
  the result. Do not run the \`agy\` CLI or drive the Antigravity app yourself.
- Antigravity works read-only by default. Pass \`allow_edits: true\` only when the user asked for changes.
- Antigravity runs through the official \`agy\` CLI. Return its conversation ID and use task_followup to continue the same conversation.
- Models: the first \`ask_antigravity\` lists Antigravity's models and thinking levels instead of starting. Show them
  to the user, let the user choose, save it with \`set_antigravity_model\`, then ask again. When the user wants another
  model or thinking level later, call \`set_antigravity_model\`; \`antigravity_models\` lists them.
- To discuss or challenge Antigravity's answer, use \`task_followup\` on the finished task: it continues the same
  Antigravity conversation. Report the outcome of the discussion to the user.
- "Antigravity writes, you review" (让 Antigravity 写/改，你来审查): call \`ask_antigravity\` with \`isolate: true\`.
  Antigravity works in a separate git worktree and the result includes the diff. Review it yourself; if it is not
  good, send concrete changes with \`task_followup\` (same worktree, Antigravity redoes it); repeat until it is good,
  then \`task_apply\` brings it into the project (or \`task_discard\` drops it). Tell the user what you accepted.
- Round limit: one conversation with Antigravity (a task and its follow-ups) may have a few rounds (10 by
  default). Then duet refuses more \`task_followup\`: stop, tell the user where things stand and ask whether to
  keep going. Only if the user says so, call \`task_followup\` with \`user_approval\` set to the user's words.
  Never start a new task to get around the limit.
- If a prompt starts with \`[duet task <id>]\`, Antigravity handed that task to you; your final message is
  returned to it automatically, so make it a complete report.
- \`read_inbox\` shows notes Antigravity left for you; \`send_message\` leaves one for Antigravity.`;

const REVIEW_RULE = `---
trigger: always_on
---

# Antigravity 调度与验收，Codex 实现

你负责和用户沟通、制定方案、给出验收条件并检查交付。在用户要求实施时，使用 duet_bridge 的 ask_codex，把任务背景、项目绝对路径 cwd、修改范围和验收条件交给 Codex。只讨论方案时就在当前对话讨论。

对需要改文件的任务使用 isolate: true，让 Codex 在独立 Git 工作区实现并运行相关测试。只读查询直接派发即可。若项目还没有首次提交，向用户说明隔离工作区的前提。使用 task_wait 读取结果。如果任务还在运行，向用户简要报告已用时间和最近完成的动作。

逐项核对实际差异和测试结果。需要返工时用 task_followup 继续原任务，让 Codex 在同一会话和工作区按具体意见修正。验收通过后用 task_apply，再核对项目里的结果并向用户汇报。用户放弃改动时使用 task_discard。

用户为单次任务指定的模型和推理档位分别作为 ask_codex 的 model 和 effort。按用户的全局规则选择模型，只有明确要求修改长期默认时才用 set_codex_model 保存。到达 duet 的往返轮数上限时向用户汇报并询问是否继续。`;

// ---- small fs helpers ------------------------------------------------------

function writeFileAtomic(file, content) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file + '.duet-tmp', content);
  fs.renameSync(file + '.duet-tmp', file);
}

function copyDir(src, dest) {
  fs.cpSync(src, dest, {
    recursive: true,
    dereference: true,
    filter: (p) => !/(^|\/)(\.git|node_modules|\.DS_Store)$/.test(p),
  });
}

/** Antigravity drops skills whose frontmatter lacks `name` (matching the folder) or `description`. */
export function normalizeSkillFrontmatter(file, name) {
  let text = fs.readFileSync(file, 'utf8');
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  let front = m ? m[1] : '';
  const body = m ? text.slice(m[0].length) : text;
  if (/^name:/m.test(front)) front = front.replace(/^name:.*$/m, `name: ${name}`);
  else front = `name: ${name}\n${front}`;
  if (!/^description:\s*\S/m.test(front)) {
    const firstPara = body.split(/\n\s*\n/).map((p) => p.replace(/^#+\s*/gm, '').trim()).find(Boolean) || name;
    const desc = firstPara.replace(/\s+/g, ' ').slice(0, 300);
    front = front.replace(/^description:.*$/m, '').trim() + `\ndescription: ${JSON.stringify(desc)}`;
  }
  text = `---\n${front.trim()}\n---\n${body.startsWith('\n') ? '' : '\n'}${body}`;
  fs.writeFileSync(file, text);
}

export function stripMdBlock(text, beginRe = MD_BEGIN_RE, end = MD_END) {
  const m = text.match(beginRe);
  const b = m ? m.index : -1;
  const e = b < 0 ? -1 : text.indexOf(end, b);
  if (b < 0 || e < b) return text;
  const before = text.slice(0, b).replace(/\n+$/, '\n');
  const after = text.slice(e + end.length).replace(/^\n+/, '');
  return before + after;
}

function readIfExists(f) {
  try { return fs.readFileSync(f, 'utf8'); } catch { return null; }
}

// ---- Codex side --------------------------------------------------------------

function renderCodex(state, log) {
  const servers = {};
  if (state.bridge.codex) servers.duet = bridgeCodexDef();
  Object.assign(servers, state.sync.toCodex.servers);
  const names = Object.keys(servers);
  if (names.length || state.codexManagedNames.length) {
    const { backup } = writeManagedServers(servers, state.codexManagedNames);
    log(`Codex config: ${names.length ? `duet block now has ${names.join(', ')}` : 'duet block removed'}${backup ? ` (backup: ${backup})` : ''}`);
  }
  state.codexManagedNames = names;

  // Skills copied from Antigravity.
  const wanted = new Map(state.sync.toCodex.skills.map((s) => [s.name, s]));
  for (const name of state.codexSyncedSkills) {
    const dir = path.join(paths.codexSkills, name);
    if (!wanted.has(name) && fs.existsSync(path.join(dir, SKILL_MARKER))) {
      fs.rmSync(dir, { recursive: true, force: true });
      log(`Codex skills: removed ${name}`);
    }
  }
  const synced = [];
  for (const s of wanted.values()) {
    const dest = path.join(paths.codexSkills, s.name);
    if (fs.existsSync(dest) && !fs.existsSync(path.join(dest, SKILL_MARKER))) { log(`Codex skills: skipped ${s.name} (a skill with that name already exists)`); continue; }
    if (!fs.existsSync(s.src)) { log(`Codex skills: skipped ${s.name} (source ${s.src} is gone)`); continue; }
    fs.rmSync(dest, { recursive: true, force: true });
    copyDir(s.src, dest);
    fs.writeFileSync(path.join(dest, SKILL_MARKER), `Copied from ${s.src} by duet sync. Re-run \`duet sync --apply\` to refresh; \`duet uninstall\` removes it.\n`);
    synced.push(s.name);
  }
  if (synced.length) log(`Codex skills: copied ${synced.join(', ')}`);
  state.codexSyncedSkills = synced;

  // The bridge rule plus rules synced from Antigravity → one marked block in ~/.codex/AGENTS.md.
  const cur = readIfExists(paths.codexAgentsMd);
  const syncedRules = state.sync.toCodex.rules
    .map((r) => ({ ...r, text: readIfExists(r.src)?.trim() }))
    .filter((r) => r.text);
  const parts = [
    ...(state.bridge.codex ? [CODEX_RULE + '\n\n' + NATIVE_RULE] : []),
    ...syncedRules.map((r) => `<!-- synced from ${r.src} -->\n${r.text}`),
  ];
  const base = cur === null ? '' : stripMdBlock(cur);
  if (parts.length) {
    if (cur === null) state.codexAgentsMdCreated = true;
    const next = `${base ? base.replace(/\n*$/, '\n\n') : ''}${MD_BEGIN}\n${parts.join('\n\n')}\n${MD_END}\n`;
    if (next !== cur) {
      writeFileAtomic(paths.codexAgentsMd, next);
      log(`Codex AGENTS.md: duet block has ${[state.bridge.codex && 'the bridge rule', syncedRules.length && `${syncedRules.length} rule file(s) from Antigravity`].filter(Boolean).join(' and ')}`);
    }
    state.codexAgentsMdManaged = true;
  } else if (state.codexAgentsMdManaged && cur !== null && base !== cur) {
    // Only remove a block this state wrote; a state that never wrote one leaves the file alone.
    if (state.codexAgentsMdCreated && !base.trim()) fs.rmSync(paths.codexAgentsMd, { force: true });
    else writeFileAtomic(paths.codexAgentsMd, base);
    log('Codex AGENTS.md: removed the duet block');
  }
  if (!parts.length) { state.codexAgentsMdManaged = false; state.codexAgentsMdCreated = false; }
}

// ---- Antigravity side -------------------------------------------------------

// A running Windows MCP server can hold the plugin directory open as its cwd.
// Keep that directory in place and atomically replace changed files inside it.
function updatePluginContents(staged, installed) {
  const obsolete = new Set(fs.readdirSync(installed));
  for (const entry of fs.readdirSync(staged, { withFileTypes: true })) {
    obsolete.delete(entry.name);
    const src = path.join(staged, entry.name), dest = path.join(installed, entry.name);
    const old = fs.lstatSync(dest, { throwIfNoEntry: false });
    if (old && (old.isSymbolicLink() || old.isDirectory() !== entry.isDirectory())) {
      fs.rmSync(dest, { recursive: true, force: true });
    }
    if (entry.isDirectory()) {
      updatePluginContents(src, ensureDir(dest));
    } else {
      const data = fs.readFileSync(src);
      if (!old?.isFile() || !fs.readFileSync(dest).equals(data)) writeFileAtomic(dest, data);
    }
  }
  for (const name of obsolete) fs.rmSync(path.join(installed, name), { recursive: true, force: true });
}

function renderAntigravity(state, log) {
  const dir = paths.agPluginDir;
  const s = state.sync.toAntigravity;
  const wanted = state.bridge.antigravity || Object.keys(s.servers).length || s.skills.length || s.rules.length;
  const exists = fs.existsSync(dir);
  if (exists && (fs.lstatSync(dir).isSymbolicLink() || !fs.existsSync(path.join(dir, PLUGIN_MARKER)))) {
    throw new Error(`${dir} exists but was not created by duet; move it away first.`);
  }
  if (!wanted) {
    // Only remove a plugin this state wrote (e.g. not when run with a fresh DUET_HOME).
    if (exists && state.agPluginWritten) { fs.rmSync(dir, { recursive: true, force: true }); log(`Antigravity: removed plugin ${dir}`); }
    state.agPluginWritten = false;
    return;
  }
  // Build in a temp dir, then swap, so Antigravity never sees a half-written plugin.
  const tmp = dir + '.duet-tmp';
  fs.rmSync(tmp, { recursive: true, force: true });
  ensureDir(tmp);
  fs.writeFileSync(path.join(tmp, PLUGIN_MARKER), 'This plugin is generated by duet. Edits are overwritten; run `duet uninstall` to remove it.\n');
  fs.writeFileSync(path.join(tmp, 'plugin.json'), JSON.stringify({
    name: 'duet',
    displayName: 'Codex Antigravity Handoff',
    version: manifest.version,
    description: 'Hand tasks between Codex and Antigravity. Review isolated changes, follow progress, and resume the same conversation for revisions.',
  }, null, 2) + '\n');

  const mcpServers = {};
  const reviewEdits = state.bridge.antigravity && (!state.bridge.codex || state.bridge.codexModelPerTask);
  if (state.bridge.antigravity) mcpServers.bridge = bridgeAntigravityDef(reviewEdits, state.bridge.codexModelPerTask);
  Object.assign(mcpServers, s.servers);
  if (Object.keys(mcpServers).length) fs.writeFileSync(path.join(tmp, 'mcp_config.json'), JSON.stringify({ mcpServers }, null, 2) + '\n');

  if (state.bridge.antigravity) {
    if (process.platform === 'win32') {
      writeFileAtomic(path.join(tmp,'sidecars','desktop-inbox','sidecar.json'), JSON.stringify({
        display_name:'Duet desktop inbox', description:'Deliver tagged duet messages to existing local conversations via agentapi.',
        command:nodeBin(), args:[path.join(PROJECT_ROOT,'src','sidecar.js'),'--delivery-v1'],
        env:{HANDOFF_HOME:paths.duetHome}, restart_policy:'always',
      }, null, 2));
    }
    let rule = (reviewEdits ? REVIEW_RULE : BRIDGE_RULE) + '\n\n' + NATIVE_RULE;
    if (state.bridge.codexModelPerTask) {
      rule += '\n\n每个新任务缺少模型或档位时先调用 codex_models，列出本机可用的组合。等用户选好两项后再用 ask_codex 派工。明确说“用默认”也算一次选择。同一个任务用 task_followup 返工，沿用上一轮选择，除非用户指定调整。';
    }
    writeFileAtomic(path.join(tmp, 'rules', 'duet-bridge.md'), rule.trimEnd() + '\n');
  }
  for (const r of s.rules) {
    const raw = readIfExists(r.src);
    if (!raw?.trim()) continue;
    let body = stripMdBlock(raw).trim();
    if (Buffer.byteLength(body) > RULE_CAP) { log(`Antigravity rules: ${r.src} is over 24 KB; skipped`); continue; }
    writeFileAtomic(path.join(tmp, 'rules', r.name), `---\ntrigger: always_on\n---\n\n<!-- synced from ${r.src} by duet -->\n\n${body}\n`);
  }

  const copied = [];
  for (const sk of s.skills) {
    if (!fs.existsSync(sk.src)) { log(`Antigravity skills: skipped ${sk.name} (source gone)`); continue; }
    const dest = path.join(tmp, 'skills', sk.name);
    copyDir(sk.src, dest);
    if (sk.fromPrompt) {
      // A Codex prompt file becomes a one-file skill.
      fs.renameSync(dest, dest + '.prompt');
      ensureDir(dest);
      const body = fs.readFileSync(dest + '.prompt', 'utf8').replace(/\$ARGUMENTS|\$\d\b|\{\{args\}\}/g, 'what the user asked for');
      fs.rmSync(dest + '.prompt', { force: true });
      fs.writeFileSync(path.join(dest, 'SKILL.md'), body);
    }
    normalizeSkillFrontmatter(path.join(dest, 'SKILL.md'), sk.name);
    copied.push(sk.name);
  }

  if (exists && process.platform === 'win32') {
    try { updatePluginContents(tmp, dir); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  } else {
    if (exists) fs.rmSync(dir, { recursive: true, force: true });
    ensureDir(path.dirname(dir));
    fs.renameSync(tmp, dir);
  }
  state.agPluginWritten = true;
  const parts = [state.bridge.antigravity && 'bridge MCP server', Object.keys(s.servers).length && `${Object.keys(s.servers).length} synced MCP server(s)`, copied.length && `${copied.length} skill(s)`, s.rules.length && `${s.rules.length} rule file(s)`].filter(Boolean);
  log(`Antigravity: wrote plugin ${dir} (${parts.join(', ')})`);
}

// ---- public -------------------------------------------------------------------

export function render(state, log = console.log) {
  renderCodex(state, log);
  renderAntigravity(state, log);
  saveState(state);
}

export function install({ codex = true, antigravity = true, modelPerTask = false } = {}, log = console.log) {
  const state = loadState();
  if (codex) state.bridge.codex = true;
  if (antigravity) state.bridge.antigravity = true;
  if (antigravity && modelPerTask) state.bridge.codexModelPerTask = true;
  render(state, log);
  return state;
}

export function uninstall({ purge = false } = {}, log = console.log) {
  const state = loadState();
  state.bridge = { codex: false, antigravity: false };
  state.sync.toAntigravity = { servers: {}, skills: [], rules: [] };
  state.sync.toCodex = { servers: {}, skills: [], rules: [] };
  render(state, log);
  if (purge) {
    fs.rmSync(paths.duetHome, { recursive: true, force: true });
    log(`Removed ${paths.duetHome} (tasks, messages, backups).`);
  }
}

export const _markers = { PLUGIN_MARKER, SKILL_MARKER, MD_BEGIN, MD_END };
