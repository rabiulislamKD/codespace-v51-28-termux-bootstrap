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
const approvals = fs.readFileSync(path.join(root, 'codespace-core-3.18.4/src-js/07-meters-approvals.js'), 'utf8');
const bridge = fs.readFileSync(path.join(root, 'codespace-core-3.18.4/src-js/09-browser-bridge.js'), 'utf8');
const bridgeClient = fs.readFileSync(path.join(root, 'codespace-core-3.18.4/src-js/03-bridge-client.js'), 'utf8');
const editor = fs.readFileSync(path.join(root, 'codespace-core-3.18.4/src-js/15-editor.js'), 'utf8');
const tools = fs.readFileSync(path.join(root, 'codespace-core-3.18.4/src-js/08-tools.js'), 'utf8');
const activity = fs.readFileSync(path.join(root, 'app/src/main/java/com/codespace/android/MainActivity.kt'), 'utf8');
const uwbOps = fs.readFileSync(path.join(root, 'app/src/main/java/com/codespace/android/UWBFileOperations.kt'), 'utf8');

function segment(source, start, end) {
  const from = source.indexOf(start); assert.notEqual(from, -1, `missing source segment: ${start}`);
  const to = source.indexOf(end, from + start.length); assert.notEqual(to, -1, `missing source boundary: ${end}`);
  return source.slice(from, to);
}
function evaluate(code, bindings = {}) { const context = { ...bindings }; vm.createContext(context); vm.runInContext(code, context, { timeout: 2000 }); return context; }
function serverFsHarness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codespace-phase22-'));
  const calls = { invalidated: 0 };
  const safe = value => { const full = path.resolve(dir, String(value)); if (full !== dir && !full.startsWith(dir + path.sep)) throw new Error('outside workspace'); return full; };
  const code = [
    segment(server, 'function fsCreate(b) {', '\nasync function fsSearch(b) {'),
    segment(server, 'function fsDelete(b) {', '\n/* 3.13.5: explorer right-click menu'),
    segment(server, 'function fsRename(b) {', '\nfunction fsMkdir(b) {'),
    segment(server, 'function fsMkdir(b) {', '\n/* ---------- workspace checkpoints ----------')
  ].join('\n');
  const context = evaluate(code + '\nthis.callCreate=fsCreate; this.callDelete=fsDelete; this.callRename=fsRename; this.callMkdir=fsMkdir;', {
    fs, path, crypto, Buffer, ROOT: dir, safe, invalidateCodeIndex: () => calls.invalidated++,
  });
  return { dir, context, calls, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('phase22: agent-server create_file uses exclusive creation and preserves existing content', () => {
  const h = serverFsHarness();
  try {
    fs.writeFileSync(path.join(h.dir, 'existing.txt'), 'keep-me');
    assert.throws(() => h.context.callCreate({ path: 'existing.txt', content: 'overwrite' }), /EEXIST|already exists/i);
    assert.equal(fs.readFileSync(path.join(h.dir, 'existing.txt'), 'utf8'), 'keep-me');
    const result = h.context.callCreate({ path: 'new.txt', content: 'hello' });
    assert.equal(result.created, true); assert.equal(result.bytes, 5);
    assert.equal(fs.readFileSync(path.join(h.dir, 'new.txt'), 'utf8'), 'hello');
    assert.throws(() => h.context.callCreate({ path: 'missing/child.txt', content: 'x' }), /Parent folder does not exist/i);
  } finally { h.cleanup(); }
});

test('phase22: agent-server rename_file rejects existing target and preserves source', () => {
  const h = serverFsHarness();
  try {
    fs.writeFileSync(path.join(h.dir, 'from.txt'), 'source');
    fs.writeFileSync(path.join(h.dir, 'to.txt'), 'destination');
    assert.throws(() => h.context.callRename({ path: 'from.txt', to: 'to.txt', fileOnly: true }), /already exists/i);
    assert.equal(fs.readFileSync(path.join(h.dir, 'from.txt'), 'utf8'), 'source');
    assert.equal(fs.readFileSync(path.join(h.dir, 'to.txt'), 'utf8'), 'destination');
    const result = h.context.callRename({ path: 'from.txt', to: 'renamed.txt', fileOnly: true });
    assert.equal(result.renamed, true);
    assert.equal(fs.existsSync(path.join(h.dir, 'from.txt')), false);
    assert.equal(fs.readFileSync(path.join(h.dir, 'renamed.txt'), 'utf8'), 'source');
  } finally { h.cleanup(); }
});

test('phase22: AI delete/rename fileOnly rejects directories and symlinks', () => {
  const h = serverFsHarness();
  try {
    fs.mkdirSync(path.join(h.dir, 'folder'));
    assert.throws(() => h.context.callDelete({ path: 'folder', fileOnly: true }), /regular non-symbolic-link files/i);
    assert.throws(() => h.context.callRename({ path: 'folder', to: 'folder2', fileOnly: true }), /regular non-symbolic-link files/i);
    if (process.platform !== 'win32') {
      fs.symlinkSync(path.join(h.dir, 'folder'), path.join(h.dir, 'link'));
      assert.throws(() => h.context.callDelete({ path: 'link', fileOnly: true }), /regular non-symbolic-link files/i);
    }
    assert.equal(fs.existsSync(path.join(h.dir, 'folder')), true);
  } finally { h.cleanup(); }
});

test('phase22: AI create_directory is non-recursive and exclusive', () => {
  const h = serverFsHarness();
  try {
    assert.throws(() => h.context.callMkdir({ path: 'missing/child' }), /Parent folder does not exist/i);
    assert.equal(h.context.callMkdir({ path: 'folder' }).created, true);
    assert.throws(() => h.context.callMkdir({ path: 'folder' }), /Already exists/i);
    assert.equal(fs.statSync(path.join(h.dir, 'folder')).isDirectory(), true);
  } finally { h.cleanup(); }
});

test('phase22: browser File System Access create fails closed when exclusive create is unavailable', async () => {
  const code = segment(approvals, 'async function fsCreate(p, content, sig) {', 'async function fsMkdir(p, sig) {') + '\nthis.callFsCreate=fsCreate;';
  const context = evaluate(code, {
    B: { ok: false }, fsHasNativeWorkspaceBridge: () => false,
    fsUsesMutationBridge: () => false, dirHandle: {}, TextEncoder,
  });
  await assert.rejects(() => context.callFsCreate('new.txt', 'text'), /Safe exclusive file creation is unavailable/i);
});

test('phase22: Android bridge fsCreate sends content through the exclusive native route', async () => {
  const code = segment(approvals, 'async function fsCreate(p, content, sig) {', 'async function fsMkdir(p, sig) {') + '\nthis.callFsCreate=fsCreate;';
  const calls = [];
  const context = evaluate(code, {
    B: { ok: true }, fsUsesMutationBridge: () => true, fsWithCreateLock: fn => fn(),
    fsBridgeMutation: async (...args) => { calls.push(args); return { created: true }; }, TextEncoder,
  });
  const result = await context.callFsCreate('src/new.js', 'const x=1;');
  assert.equal(result.created, true);
  assert.equal(calls[0][0], '/fs/create');
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0][1])), { path: 'src/new.js', content: 'const x=1;' });
});

test('phase22: UWB rename adapter maps HTTP path to native from schema and preserves fileOnly', () => {
  const adapter = segment(bridgeClient, 'async function uwbCall(pathname, body, signal) {', '\n/* ---- 3.10: background task bar');
  assert.match(adapter, /params\.from = params\.from \|\| params\.path/);
  assert.match(adapter, /delete params\.path/);
  const ops = segment(uwbOps, 'fun renameFile(params: JSONObject): JSONObject {', '\n    /**\n     * Delete file or directory');
  assert.match(ops, /optString\("from"/);
  assert.match(ops, /optBoolean\("fileOnly", false\)/);
  assert.match(ops, /require\(source\.isFile\)/);
  assert.match(ops, /if \(!requestApprovalSync\("Move or rename".*requireInteractive = true\)\)/s);
});

test('phase22: Android UWB create and directory creation require interactive approval', () => {
  const create = segment(uwbOps, 'fun createFile(params: JSONObject): JSONObject {', '\n    /**\n     * Create directory');
  const mkdir = segment(uwbOps, 'fun createDirectory(params: JSONObject): JSONObject {', '\n    /**\n     * Rename or move file/directory');
  assert.match(create, /requestApprovalSync\("Create file".*requireInteractive = true\)/s);
  assert.match(mkdir, /requestApprovalSync\("Create folder".*requireInteractive = true\)/s);
  assert.match(mkdir, /exclusive && index == parts\.lastIndex/);
  assert.match(activity, /File\.createNewFile\(\)/);
  assert.match(activity, /Files\.move\(source\.toPath\(\), target\.toPath\(\)\)/);
  assert.match(activity, /Destination appeared while file creation was being approved/);
  assert.match(activity, /Destination appeared while rename was being approved/);
});

test('phase22: editor guard protects dirty/stale exact files and folders; successful changes close clean tabs', () => {
  const code = segment(editor, 'function editorCanonicalPath(path) {', '\nfunction showPanel(') + '\nthis.state=editorPathState; this.guard=editorGuardWorkspaceMutation; this.apply=editorApplyWorkspaceMutation;';
  const tabs = [
    { id: 'dirty', type: 'file', path: 'src/dirty.js', dirty: true, stale: false },
    { id: 'stale', type: 'file', path: 'src/stale.js', dirty: false, stale: true },
    { id: 'clean', type: 'file', path: 'src/clean.js', dirty: false, stale: false },
  ];
  const closed = [];
  const context = evaluate(code, { tabs, activeTab: 'clean', navigator: { userAgent: 'Android' }, closeTab: id => { closed.push(id); const i = tabs.findIndex(t => t.id === id); if (i >= 0) tabs.splice(i, 1); }, renderTabs() {}, activate() {} });
  assert.equal(context.guard([{ path: 'src/dirty.js' }], 'write').ok, false);
  assert.equal(context.guard([{ path: 'src' , recursive: true }], 'delete').ok, false);
  assert.equal(context.guard([{ path: 'src/clean.js' }], 'write').ok, true);
  assert.equal(context.guard([{ path: 'src/../src/dirty.js' }], 'write').ok, false);
  context.apply('write', 'src/clean.js');
  assert.deepEqual(closed, ['clean']);
});


test('phase22: rename and delete abort when the file version changes during approval/checkpoint', () => {
  const code = segment(bridge, 'function workspaceFileVersionChanged(before, after) {', '\nasync function execTool(call, sig)') + '\nthis.changed=workspaceFileVersionChanged;';
  const context = evaluate(code);
  const original = { isFile: true, size: 12, mtime: 1000, ctime: 900 };
  assert.equal(context.changed(original, { ...original }), false);
  assert.equal(context.changed(original, { ...original, mtime: 1001 }), true);
  assert.equal(context.changed(original, { ...original, size: 13 }), true);
  assert.equal(context.changed(original, { isFile: true, size: 12 }), true, 'missing version metadata must fail closed');
  assert.equal(context.changed(original, { ...original, ctime: 901 }), true);
  assert.match(bridge, /Rename conflict: source file changed while approval\/checkpoint was pending/);
  assert.match(bridge, /Delete conflict: file changed while approval\/checkpoint was pending/);
  assert.match(bridge, /Directory destination appeared while preparing the operation/);
});

test('phase22: AI tools and workflow enforce lifecycle tools and revalidate editor/workspace state', () => {
  for (const name of ['editor_state', 'create_file', 'create_directory', 'rename_file', 'delete_file']) assert.match(tools, new RegExp("name: '" + name + "'"));
  assert.match(tools, /EDITOR AND FILE LIFECYCLE/);
  for (const operation of ["case 'create_file':", "case 'create_directory':", "case 'rename_file':", "case 'delete_file':"]) assert.ok(bridge.includes(operation));
  assert.match(bridge, /Unchanged since you read it earlier in this request/);
  assert.match(bridge, /return editorWarning \+ 'Unchanged since you read it earlier/);
  assert.match(bridge, /read_file' && out\.st === 'ok' && !out\.text\.startsWith\('WARNING:'\)/);
  assert.match(bridge, /Edit conflict: .*changed after the AI prepared this edit/s);
  assert.match(bridge, /Write conflict: .*changed after approval/s);
  assert.match(bridge, /editorApplyWorkspaceMutation\('write', a\.path\)/);
  assert.match(bridge, /for \(const p of paths\) editorApplyWorkspaceMutation\('write', p\)/);
});
