// codexBin() should pick the newest codex among PATH and the Codex.app bundle.
// Uses fake binaries only; the real Codex is never run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function fakeCodex(dir, version, onPath = false) {
  fs.mkdirSync(dir, { recursive: true });
  if (process.platform === 'win32') {
    if (onPath) fs.writeFileSync(path.join(dir, 'codex.cmd'), '@exit /b 99\r\n');
    const script = onPath ? path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js') : path.join(dir, 'codex.mjs');
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, `console.log('codex-cli ${version}')`);
    return script;
  }
  const f = path.join(dir, 'codex');
  fs.writeFileSync(f, `#!/bin/sh\necho "codex-cli ${version}"\n`);
  fs.chmodSync(f, 0o755);
  return f;
}

// Each case runs in a fresh process because codexBin() caches its answer.
function pick({ pathVersion, appVersion }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'duet-bin-'));
  const onPath = pathVersion && fakeCodex(path.join(tmp, 'path-bin'), pathVersion, true);
  const app = appVersion ? fakeCodex(path.join(tmp, 'app'), appVersion) : path.join(tmp, 'missing', 'codex');
  const env = { ...process.env, HOME: tmp, PATH: path.join(tmp, 'path-bin'), DUET_CODEX_APP_BIN: app };
  delete env.DUET_CODEX_BIN;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e',
    `import { codexBin } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'src', 'paths.js')).href)}; console.log(codexBin());`], { env, encoding: 'utf8' }).trim();
  fs.rmSync(tmp, { recursive: true, force: true });
  return { out, onPath, app };
}

test('prefers the app-bundled CLI when it is newer', () => {
  const r = pick({ pathVersion: '0.142.4', appVersion: '0.144.2' });
  assert.equal(r.out, r.app);
});

test('prefers the PATH CLI when it is newer', () => {
  const r = pick({ pathVersion: '0.150.0', appVersion: '0.144.2' });
  assert.equal(r.out, r.onPath);
});

test('compares versions numerically, not as strings', () => {
  const r = pick({ pathVersion: '0.99.0', appVersion: '0.100.0' });
  assert.equal(r.out, r.app);
});

test('works with only one of them installed', () => {
  const onlyPath = pick({ pathVersion: '0.1.0' });
  assert.equal(onlyPath.out, onlyPath.onPath);
  const r = pick({ appVersion: '0.2.0' });
  assert.equal(r.out, r.app);
});
