'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const vm = require('node:vm');

const root = path.join(__dirname, '../..');
const server = fs.readFileSync(path.join(root, 'codespace-core-3.18.4/agent-server.js'), 'utf8');
const tools = fs.readFileSync(path.join(root, 'codespace-core-3.18.4/src-js/08-tools.js'), 'utf8');
function sourceBetween(a, b) {
  const start = server.indexOf(a), end = server.indexOf(b, start + a.length);
  assert.notEqual(start, -1); assert.notEqual(end, -1);
  return server.slice(start, end);
}
function harness(setup = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codespace-phase21-'));
  const history = [], calls = { permission: 0, checkpoint: 0, invalidate: 0 };
  const code = sourceBetween('/* 3.11: serialization lock for file-mutating batch operations', 'async function indexRename(b) {');
  const context = {
    fs, path, crypto, process, Buffer, ROOT: dir, BINARY: /\.(?:png|jpe?g|gif|zip|pdf|so|apk)$/i,
    safe: p => { const f = path.resolve(dir, p); if (!(f === dir || f.startsWith(dir + path.sep))) throw new Error('outside'); return f; },
    permGuard: () => { calls.permission++; return null; },
    cpCreate: async () => { calls.checkpoint++; if (setup.beforeWrite) setup.beforeWrite(dir); return { id: 'cp21' }; },
    pushFileHistory: (rel, content) => history.push({ rel, content }),
    invalidateCodeIndex: () => { calls.invalidate++; },
    setTimeout, clearTimeout, console
  };
  vm.createContext(context);
  vm.runInContext(code + '\nthis.runBatch = fsEditBatch;', context, { timeout: 2000 });
  return { dir, context, history, calls, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('phase21: rejects batches over 50 without truncating or touching files', async () => {
  const h = harness();
  try {
    const edits = Array.from({ length: 51 }, (_, i) => ({ path: `f${i}.txt`, content: 'x' }));
    await assert.rejects(() => h.context.runBatch({ edits }), /maximum 50/i);
    assert.equal(h.calls.permission, 0);
    assert.equal(fs.readdirSync(h.dir).length, 0);
  } finally { h.cleanup(); }
});

test('phase21: rejects duplicate paths including normalized aliases', async () => {
  const h = harness();
  try {
    fs.writeFileSync(path.join(h.dir, 'a.txt'), 'old');
    await assert.rejects(() => h.context.runBatch({ edits: [
      { path: 'a.txt', content: 'one' }, { path: './a.txt', content: 'two' }
    ] }), /duplicate path/i);
    assert.equal(fs.readFileSync(path.join(h.dir, 'a.txt'), 'utf8'), 'old');
    assert.equal(h.history.length, 0);
  } finally { h.cleanup(); }
});

test('phase21: expected_content prevents stale AI context from overwriting newer content', async () => {
  const h = harness();
  try {
    fs.writeFileSync(path.join(h.dir, 'a.txt'), 'newer');
    await assert.rejects(() => h.context.runBatch({ edits: [{ path: 'a.txt', content: 'replacement', expected_content: 'older' }] }), /changed after the AI edit preview/i);
    assert.equal(fs.readFileSync(path.join(h.dir, 'a.txt'), 'utf8'), 'newer');
    assert.equal(h.history.length, 0);
  } finally { h.cleanup(); }
});

test('phase21: revalidates every file after asynchronous checkpoint and before first write', async () => {
  const h = harness({ beforeWrite: dir => fs.writeFileSync(path.join(dir, 'b.txt'), 'external change') });
  try {
    fs.writeFileSync(path.join(h.dir, 'a.txt'), 'a0');
    fs.writeFileSync(path.join(h.dir, 'b.txt'), 'b0');
    await assert.rejects(() => h.context.runBatch({ edits: [
      { path: 'a.txt', content: 'a1' }, { path: 'b.txt', content: 'b1' }
    ] }), /changed while the batch was being prepared/i);
    assert.equal(fs.readFileSync(path.join(h.dir, 'a.txt'), 'utf8'), 'a0');
    assert.equal(fs.readFileSync(path.join(h.dir, 'b.txt'), 'utf8'), 'external change');
    assert.equal(h.history.length, 0);
  } finally { h.cleanup(); }
});

test('phase21: commits multi-file edits and undo history only after all writes verify', async () => {
  const h = harness();
  try {
    fs.writeFileSync(path.join(h.dir, 'a.txt'), 'a0');
    fs.writeFileSync(path.join(h.dir, 'b.txt'), 'b0');
    const result = await h.context.runBatch({ edits: [
      { path: 'a.txt', old_text: 'a0', new_text: 'a1', expected_content: 'a0' },
      { path: 'b.txt', content: 'b1', expected_content: 'b0' }
    ] });
    assert.equal(result.applied, 2);
    assert.equal(result.verified, true);
    assert.equal(fs.readFileSync(path.join(h.dir, 'a.txt'), 'utf8'), 'a1');
    assert.equal(fs.readFileSync(path.join(h.dir, 'b.txt'), 'utf8'), 'b1');
    assert.deepEqual(h.history.map(x => x.rel).sort(), ['a.txt', 'b.txt']);
    assert.equal(h.calls.invalidate, 1);
  } finally { h.cleanup(); }
});

test('phase21: failed second write rolls back first and does not create undo history', async () => {
  const h = harness();
  try {
    fs.writeFileSync(path.join(h.dir, 'a.txt'), 'a0');
    fs.writeFileSync(path.join(h.dir, 'b.txt'), 'b0');
    const realAtomicWrite = h.context.atomicWrite;
    let writes = 0;
    h.context.atomicWrite = (file, content, mode) => {
      writes++;
      if (writes === 2) throw new Error('simulated second-write failure');
      return realAtomicWrite(file, content, mode);
    };
    await assert.rejects(() => h.context.runBatch({ edits: [
      { path: 'a.txt', content: 'a1' }, { path: 'b.txt', content: 'b1' }
    ] }), /all started file writes were restored/i);
    assert.equal(fs.readFileSync(path.join(h.dir, 'a.txt'), 'utf8'), 'a0');
    assert.equal(fs.readFileSync(path.join(h.dir, 'b.txt'), 'utf8'), 'b0');
    assert.equal(h.history.length, 0);
  } finally { h.cleanup(); }
});

test('phase21: AI multi_edit contract documents bounded distinct-file edits and snapshot checks', () => {
  const line = tools.split('\n').find(x => x.includes("name: 'multi_edit'")) || '';
  assert.match(line, /1–50 coordinated text edits/);
  assert.match(line, /duplicate paths are rejected/i);
  assert.match(line, /expected_content/);
  assert.match(line, /re-read before any write/i);
});
