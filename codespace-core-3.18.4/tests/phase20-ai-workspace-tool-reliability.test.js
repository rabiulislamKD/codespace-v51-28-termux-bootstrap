'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '../..');
const approvalsPath = path.join(root, 'codespace-core-3.18.4/src-js/07-meters-approvals.js');
const bridgePath = path.join(root, 'codespace-core-3.18.4/src-js/09-browser-bridge.js');
const toolsPath = path.join(root, 'codespace-core-3.18.4/src-js/08-tools.js');
const activityPath = path.join(root, 'app/src/main/java/com/codespace/android/MainActivity.kt');
const bridgeClientPath = path.join(root, 'codespace-core-3.18.4/src-js/03-bridge-client.js');
const serverPath = path.join(root, 'codespace-core-3.18.4/agent-server.js');
const approvals = fs.readFileSync(approvalsPath, 'utf8');
const bridge = fs.readFileSync(bridgePath, 'utf8');
const tools = fs.readFileSync(toolsPath, 'utf8');
const activity = fs.readFileSync(activityPath, 'utf8');
const bridgeClient = fs.readFileSync(bridgeClientPath, 'utf8');
const server = fs.readFileSync(serverPath, 'utf8');

function segment(source, start, end) {
  const from = source.indexOf(start);
  assert.notEqual(from, -1, `missing source segment: ${start}`);
  const to = source.indexOf(end, from + start.length);
  assert.notEqual(to, -1, `missing segment boundary: ${end}`);
  return source.slice(from, to);
}

function evaluate(source, bindings) {
  const context = { ...bindings };
  vm.createContext(context);
  vm.runInContext(source, context, { timeout: 1000 });
  return context;
}

test('phase20: Android metadata stat normalizes native and UWB-style file types', async () => {
  const code = segment(approvals, 'async function fsStat(p, sig) {', 'async function fsRead(p, sig) {') + '\nthis.callFsStat = fsStat;';
  const calls = [];
  const context = evaluate(code, {
    B: { ok: true },
    outsideApproved: async (...args) => { calls.push(args); return { type: 1, size: 123 }; }
  });
  const result = await context.callFsStat('src/Main.kt', null);
  assert.equal(result.exists, true);
  assert.equal(result.isFile, true);
  assert.equal(result.isDirectory, false);
  assert.equal(result.size, 123);
  assert.equal(calls[0][0], '/fs/stat');
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0][1])), { path: 'src/Main.kt' });
});

test('phase20: missing target is distinguished from permission or bridge failures', async () => {
  const code = segment(approvals, 'async function fsStat(p, sig) {', 'async function fsRead(p, sig) {') + '\nthis.callFsStat = fsStat;';
  const missing = evaluate(code, {
    B: { ok: true },
    outsideApproved: async () => { throw new Error('Path not found: new-file.txt'); }
  });
  assert.equal((await missing.callFsStat('new-file.txt')).exists, false);
  const denied = evaluate(code, {
    B: { ok: true },
    outsideApproved: async () => { throw new Error('Workspace permission denied'); }
  });
  await assert.rejects(() => denied.callFsStat('locked.txt'), /permission denied/i);
});

test('phase20: browser workspace stat recognizes an existing directory', async () => {
  const code = segment(approvals, 'async function fsStat(p, sig) {', 'async function fsRead(p, sig) {') + '\nthis.callFsStat = fsStat;';
  const typeMismatch = Object.assign(new Error('Path is a directory'), { name: 'TypeMismatchError' });
  const parent = {
    getFileHandle: async () => { throw typeMismatch; },
    getDirectoryHandle: async () => ({ kind: 'directory' })
  };
  const context = evaluate(code, {
    B: { ok: false }, dirHandle: {}, cleanPath: value => value.split('/'),
    getDir: async () => parent
  });
  const result = await context.callFsStat('src');
  assert.equal(result.exists, true);
  assert.equal(result.isDirectory, true);
  assert.equal(result.isFile, false);
});

test('phase20: Android list_files carries native truncation into the AI-visible result', async () => {
  const code = segment(approvals, 'async function fsList(p, recursive, sig) {', 'async function fsSearch(q, p, sig) {') + '\nthis.callFsList = fsList;';
  const context = evaluate(code, {
    B: { ok: true },
    outsideApproved: async () => ({ entries: ['a.kt', 'b.kt'], truncated: true, limit: 300 })
  });
  const rows = Array.from(await context.callFsList('.', true, null));
  assert.equal(rows[0], 'a.kt');
  assert.match(rows.at(-1), /incomplete.*300 entries.*narrower subfolders/i);
});

test('phase20: invalid workspace listings fail visibly instead of appearing empty', async () => {
  const code = segment(approvals, 'async function fsList(p, recursive, sig) {', 'async function fsSearch(q, p, sig) {') + '\nthis.callFsList = fsList;';
  const context = evaluate(code, { B: { ok: true }, outsideApproved: async () => ({}) });
  await assert.rejects(() => context.callFsList('.', false, null), /invalid response.*complete file listing/i);
});

test('phase20: Android native Local and SAF listings explicitly report their 300-entry cap', () => {
  const local = segment(activity, 'private fun localFsList(path: String, recursive: Boolean): JSONObject {', 'private fun localFsMkdir(path: String): JSONObject {');
  const saf = segment(activity, 'private fun safFsList(path: String, recursive: Boolean): JSONObject {', 'private fun safFsStat(path: String): JSONObject {');
  for (const body of [local, saf]) {
    assert.match(body, /if \(count >= 300\) \{ truncated = true; return \}/);
    assert.match(body, /\.put\("truncated", truncated\)/);
    assert.match(body, /\.put\("limit", 300\)/);
  }
  assert.match(local, /folder\.listFiles\(\)\s*\?:\s*throw IllegalStateException/);
});

test('phase20: write_file verifies destination type before deciding create versus overwrite', () => {
  const body = segment(bridge, "case 'write_file': {", "\n      }\n    }\n    const grp");
  assert.ok(body.indexOf('await fsStat(a.path, sig)') >= 0);
  assert.ok(body.indexOf('await fsStat(a.path, sig)') < body.indexOf('await fsRead(a.path, sig)'));
  assert.match(body, /destination type could not be verified/);
  assert.match(body, /Existing file content could not be read/);
  assert.match(body, /OVERWRITES existing file/);
  assert.doesNotMatch(body, /catch\s*\{\s*exists\s*=\s*false/);
});

test('phase20: contradictory destination metadata is rejected before write approval', () => {
  const body = segment(bridge, "case 'write_file': {", "\n      }\n    }\n    const grp");
  assert.match(body, /metadataContradictory/);
  assert.match(body, /No file was changed/);
});

test('phase20: metadata route is native-routed for selected Android workspaces', () => {
  assert.ok(bridgeClient.includes('fs\\/(list|read|write|create|mkdir|rename|delete|search|stat|metadata|history'));
  assert.match(activity, /"\/fs\/stat", "\/fs\/metadata" -> if \(hasSafWorkspace\(\)\) safFsStat\(body\.optString\("path", ""\)\) else localFsStat/);
});


test('phase20: connected agent-server provides the same file metadata contract', () => {
  const body = segment(server, 'function fsStat(b) {', 'function fsRead(b) {');
  const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'codespace-phase20-stat-'));
  try {
    fs.writeFileSync(path.join(temp, 'source.txt'), 'source');
    fs.mkdirSync(path.join(temp, 'folder'));
    const context = evaluate(body + '\nthis.callFsStat = fsStat;', {
      fs,
      fsAccess: p => ({ full: path.join(temp, p) })
    });
    const file = context.callFsStat({ path: 'source.txt' });
    assert.equal(file.exists, true);
    assert.equal(file.isFile, true);
    assert.equal(file.type, 1);
    assert.equal(file.size, 6);
    const directory = context.callFsStat({ path: 'folder' });
    assert.equal(directory.isDirectory, true);
    assert.equal(directory.type, 2);
    const missing = context.callFsStat({ path: 'new.txt' });
    assert.equal(missing.exists, false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('phase20: agent-server exposes stat and bounded list metadata routes', () => {
  assert.match(server, /case '\/fs\/stat': return send\(res, 200, fsStat\(b\)\)/);
  const list = segment(server, 'function fsList(b) {', 'function fsStat(b) {');
  assert.match(list, /entries\.length >= 300\) \{ truncated = true; break; \}/);
  assert.match(list, /return \{ entries, truncated, limit: 300 \}/);
});

test('phase20: AI tool descriptions explain partial listings and non-readable overwrites', () => {
  assert.match(tools, /If the result says the listing is incomplete, inspect narrower subfolders/);
  assert.match(tools, /An unreadable existing file is rejected rather than overwritten/);
});
