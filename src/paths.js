// Every filesystem location duet touches, in one place.
// All of them follow $HOME, so tests can point HOME at a temp dir.
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const home = () => process.env.HOME || os.homedir();
const windows = process.platform === 'win32';
export const localAppData = () => process.env.LOCALAPPDATA || path.join(home(), 'AppData', 'Local');

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CLI_PATH = path.join(PROJECT_ROOT, 'bin', 'handoff.js');

export const paths = {
  // duet's own state
  get duetHome() { return path.resolve(process.env.HANDOFF_HOME || process.env.DUET_HOME || path.join(home(), '.duet')); },
  get hubDb() { return path.join(this.duetHome, 'hub.db'); },
  get jobsDir() { return path.join(this.duetHome, 'jobs'); },
  get backupsDir() { return path.join(this.duetHome, 'backups'); },
  get stateFile() { return path.join(this.duetHome, 'state.json'); },

  // Codex
  get codexHome() { return process.env.CODEX_HOME || path.join(home(), '.codex'); },
  get codexConfig() { return path.join(this.codexHome, 'config.toml'); },
  get codexSkills() { return path.join(this.codexHome, 'skills'); },
  get codexPrompts() { return path.join(this.codexHome, 'prompts'); },
  get codexAgentsMd() { return path.join(this.codexHome, 'AGENTS.md'); },

  // Antigravity (global customizations live in ~/.gemini/config)
  get geminiHome() { return path.join(home(), '.gemini'); },
  get agConfigDir() { return path.join(this.geminiHome, 'config'); },
  get agMcpConfig() { return path.join(this.agConfigDir, 'mcp_config.json'); },
  get agSkills() { return path.join(this.agConfigDir, 'skills'); },
  get agPluginsDir() { return path.join(this.agConfigDir, 'plugins'); },
  get agPluginDir() { return path.join(this.agPluginsDir, 'duet'); },
  get agRuleFiles() {
    return [
      path.join(this.agConfigDir, 'AGENTS.md'),
      path.join(this.agConfigDir, 'GEMINI.md'),
      path.join(this.geminiHome, 'GEMINI.md'),
    ];
  },
};

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Find an executable on PATH (no shell). */
export function which(name) {
  const names = windows && !path.extname(name) ? [name + '.exe', name + '.com'] : [name];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const filename of names) {
      const p = path.join(windows ? dir.replace(/^"(.*)"$/, '$1') : dir, filename);
      try {
        fs.accessSync(p, fs.constants.X_OK);
        if (fs.statSync(p).isFile()) return p;
      } catch { /* keep looking */ }
    }
  }
  return null;
}

// npm installs a .cmd shim on Windows. Invoke its Node entry point directly so
// paths and task arguments never have to pass through cmd.exe.
export function programArgs(bin, args) {
  return /\.[cm]?js$/i.test(bin) ? [process.execPath, [bin, ...args]] : [bin, args];
}

// CLIs bundled in the desktop apps. The ChatGPT app's copy is what its Codex uses and is
// usually the newest; the model catalog depends on the client version, so newest wins.
function codexAppBins() {
  if (process.env.DUET_CODEX_APP_BIN) return [process.env.DUET_CODEX_APP_BIN];
  const hint = process.env.DUET_CODEX_DESKTOP_HINT;
  if (hint && fs.existsSync(hint)) return [hint];
  if (!windows) return [
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
    '/Applications/Codex.app/Contents/Resources/codex',
  ];
  const candidates = [];
  // The plugin inherits Antigravity's PATH, not the Codex desktop PATH.
  try {
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const root = execFileSync(ps, ['-NoProfile','-NonInteractive','-Command',
      '(Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation'],
      {windowsHide:true, timeout:8000, encoding:'utf8', stdio:['ignore','pipe','ignore']}).trim();
    if (path.isAbsolute(root)) candidates.push(path.join(root,'app','resources','codex.exe'));
  } catch { /* Windows without the Store package */ }
  const dir = path.join(localAppData(), 'OpenAI', 'Codex', 'bin');
  try {
    candidates.push(...fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory())
      .map((d) => path.join(dir, d.name, 'codex.exe')));
  } catch { /* optional standalone releases */ }
  return candidates;
}
let codexBinCache;

function codexVersion(bin) {
  try {
    const out = execFileSync(...programArgs(bin, ['--version']), { encoding: 'utf8', timeout: 8000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const m = out.match(/(\d+)\.(\d+)\.(\d+)/);
    return m ? m.slice(1).map(Number) : null;
  } catch { return null; }
}

const newer = (a, b) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]; return false; };

/**
 * The codex binary to run: DUET_CODEX_BIN if set, otherwise the newest of the
 * CLI on PATH and the one bundled in Codex.app (the standalone CLI often lags
 * the app, and new models refuse old CLIs).
 */
export function codexBin() {
  if (process.env.DUET_CODEX_BIN) return process.env.DUET_CODEX_BIN;
  if (codexBinCache && fs.existsSync(codexBinCache)) return codexBinCache;
  const shim = windows && which('codex.cmd');
  const npmCli = shim && path.join(path.dirname(shim), 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  const candidates = [...new Set([which('codex'), npmCli, path.join(home(), '.local', 'bin', windows ? 'codex.exe' : 'codex'), ...codexAppBins()])]
    .filter((p) => p && fs.existsSync(p))
    .map((p) => ({ p, v: codexVersion(p) }))
    .filter((c) => c.v);
  candidates.sort((a, b) => (newer(a.v, b.v) ? -1 : newer(b.v, a.v) ? 1 : 0));
  codexBinCache = candidates[0]?.p || which('codex') || 'codex';
  return codexBinCache;
}

/** A stable node path for MCP configs: prefer the PATH shim over a versioned install dir. */
export function nodeBin() {
  return which('node') || process.execPath;
}
