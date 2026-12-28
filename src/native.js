// Only inspect the requested local ID. The clients own all session writes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { paths } from './paths.js';

function one(file, sql, ...params) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare(sql).get(...params); }
  finally { db.close(); }
}

// agy 1.6.4 gen_metadata.data: field 3 (request) -> 28 (selected model slug).
// Do not search the blob for model names: it also contains the whole catalog.
export function bytes(buf, field) {
  let i = 0;
  function uint() {
    let n = 0;
    for (let shift = 0; shift < 70 && i < buf.length; shift += 7) {
      const b = buf[i++];
      n += (b & 127) * 2 ** shift;
      if (!(b & 128)) return n;
    }
    throw Error('Invalid session metadata');
  }
  while (i < buf.length) {
    const tag = uint(), wire = tag % 8;
    if (wire === 0) uint();
    else if (wire === 1) i += 8;
    else if (wire === 5) i += 4;
    else if (wire === 2) {
      const size = uint();
      if (size > buf.length - i) throw Error('Truncated session metadata');
      if (tag === field * 8 + 2) return buf.subarray(i, i + size);
      i += size;
    } else throw Error('Unsupported session metadata');
  }
  throw Error('Missing model metadata. No default model will be substituted.');
}

export function agModel(data) {
  const model = Buffer.from(bytes(bytes(data, 3), 28)).toString();
  const m = /^([a-z0-9][a-z0-9._-]*)-(low|medium|high|xhigh|max)$/.exec(model);
  if (!m) throw Error('Unrecognized model or thinking level. Resume in the original client.');
  return { model, effort: m[2] };
}

function folder(dir) {
  if (!dir || !path.isAbsolute(dir) || !fs.statSync(dir).isDirectory()) throw Error('Missing native workspace.');
  return fs.realpathSync.native(dir);
}

export function inspectSession(peer, id, cwd) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) throw Error('Invalid native session UUID');
  id = id.toLowerCase();
  let info;
  if (peer === 'codex') {
    const row = one(path.join(paths.codexHome, 'state_5.sqlite'),
      'SELECT cwd, model, reasoning_effort AS effort FROM threads WHERE id=? AND archived=0', id);
    if (!row?.model || !row.effort) throw Error('No active local Codex record with known model and effort.');
    info = { ...row, store: 'codex', cwd: folder(row.cwd) };
  } else if (peer === 'antigravity') {
    const stores = ['antigravity', 'antigravity-cli'].filter(s =>
      fs.existsSync(path.join(paths.geminiHome, s, 'conversations', id + '.db')));
    if (stores.length !== 1) throw Error(stores.length ? 'Ambiguous duplicate conversation stores.' : 'Conversation file not found locally.');
    const store = stores[0], root = path.join(paths.geminiHome, store);
    const row = one(path.join(root, 'conversation_summaries.db'),
      'SELECT workspace_uris, status, not_fully_idle FROM conversation_summaries WHERE conversation_id=?', id);
    if (!row || row.not_fully_idle || row.status !== 'CASCADE_RUN_STATUS_IDLE') throw Error('Conversation busy or idle status unavailable. Wait for the original client.');
    const dirs = JSON.parse(row.workspace_uris).map(uri => folder(fileURLToPath(uri)));
    const dir = cwd ? folder(cwd) : dirs.length === 1 && dirs[0];
    if (!dir || !dirs.some(d => !path.relative(d, dir))) throw Error('Specify an original workspace as cwd.');
    const record = one(path.join(root,'conversations',id+'.db'), 'SELECT data FROM gen_metadata ORDER BY idx DESC LIMIT 1');
    if (!record?.data) throw Error('No previous generation metadata.');
    info = { store, cwd: dir, ...agModel(record.data) };
  } else throw Error('Unknown peer');
  if (cwd && path.relative(folder(cwd), info.cwd)) throw Error('Workspace differs from original session.');
  return { session_id: id, ...info };
}
