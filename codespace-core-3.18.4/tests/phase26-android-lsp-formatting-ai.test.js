'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '../..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const tools = read('codespace-core-3.18.4/src-js/08-tools.js');
const bridge = read('codespace-core-3.18.4/src-js/09-browser-bridge.js');
const marketplace = read('codespace-core-3.18.4/src-js/24-vscode-marketplace.js');
const workspaceEdits = read('codespace-core-3.18.4/src-js/24-lsp-workspace-edits.js');
const approvals = read('codespace-core-3.18.4/src-js/07-meters-approvals.js');
const activity = read('app/src/main/java/com/codespace/android/MainActivity.kt');
const host = read('app/src/main/java/com/codespace/android/AndroidLanguageServerHost.kt');
const client = read('codespace-core-3.18.4/src-js/03-bridge-client.js');

const block = (source, start, end) => {
  const a = source.indexOf(start);
  assert.notEqual(a, -1, `missing start marker: ${start}`);
  const b = source.indexOf(end, a + start.length);
  assert.notEqual(b, -1, `missing end marker: ${end}`);
  return source.slice(a, b);
};

test('phase26: Android LSP formatting options are part of the existing format_code AI tool', () => {
  const definition = block(tools, "{ name: 'format_code'", "  { name: 'dependency_analysis'");
  assert.match(definition, /Android Local/);
  assert.match(definition, /textDocument\/formatting/);
  assert.match(definition, /path:/);
  assert.match(definition, /tab_size:/);
  assert.match(definition, /insert_spaces:/);
});

test('phase26: Android Local format handler requires a path, approval, checkpoint and editor lease', () => {
  const handler = block(bridge, "case 'format_code': {", "    case 'dependency_analysis': {");
  assert.match(handler, /if \(p18AndroidLocal\(\)\)/);
  assert.match(handler, /Android Local formatting operates on one file at a time/);
  assert.match(handler, /approve\('Format this file with its configured language server\?/);
  assert.match(handler, /editorGuardWorkspaceMutation/);
  assert.match(handler, /editorAcquireWorkspaceLease/);
  assert.match(handler, /androidLspFormatWorkspaceFile\(filePath/);
  assert.match(handler, /lease\.release\(\)/);
  assert.doesNotMatch(handler.slice(0, handler.indexOf("      if (!await approve('Format code?")), /bcall\('\/dev\/format'/);
});

test('phase26: formatter uses only the active Android Local workspace and rejects SAF / wrong-root sessions', () => {
  const helper = block(marketplace, '// AI-facing formatter path:', 'async function androidLspAdvanced(feature)');
  assert.match(helper, /info\.platform!=='android'/);
  assert.match(helper, /info\.safWorkspace===true/);
  assert.match(helper, /editorGuardWorkspaceMutation/);
  assert.match(helper, /sessionRoot!==root/);
  assert.match(helper, /status\.running!==true/);
  assert.match(helper, /status\.initialized!==true/);
  assert.match(helper, /androidLspEnsureSession\(language\)/);
});

test('phase26: formatter synchronizes the source document and sends bounded LSP formatting request', () => {
  const helper = block(marketplace, '// AI-facing formatter path:', 'async function androidLspAdvanced(feature)');
  assert.match(helper, /\/fs\/read/);
  assert.match(helper, /androidLspDocumentSnapshots/);
  assert.match(helper, /\/lsp\/document\/open/);
  assert.match(helper, /\/lsp\/document\/change/);
  assert.match(helper, /\/lsp\/formatting/);
  assert.match(helper, /androidLspWaitResponse\(session\.id,request\.requestId,10000\)/);
  assert.match(helper, /Array\.isArray\(edits\)/);
  assert.match(helper, /edits\.length>500/);
  assert.match(helper, /ensureTurnCheckpoint\('LSP format:/);
  assert.match(helper, /androidLspApplyWorkspaceEdit\(session/);
  assert.match(helper, /\/lsp\/document\/close/);
});

test('phase26: native endpoint and host already expose LSP textDocument/formatting', () => {
  assert.match(activity, /"\/lsp\/formatting" -> AndroidLanguageServerHost\.request\([^\n]*"textDocument\/formatting"/);
  assert.match(host, /\.put\("formatting", JSONObject\(\)\)/);
});

test('phase26: Android bridge routes LSP requests and transactional workspace edits to native', () => {
  assert.ok(client.includes('lsp\\/[a-z0-9/_-]+'));
  assert.ok(client.includes('fs\\/(list|read|write|create|mkdir|rename|delete|search|stat|metadata|history|undo|redo|editbatch)'));
  assert.match(activity, /"\/fs\/editbatch" -> localFsEditBatch\(body\)/);
});

test('phase26: LSP formatter edit application rejects ambiguous overlap and preserves UTF-16 offsets', () => {
  const context = { URL, Object, Array, Number, String, Error, globalThis: {} };
  vm.runInNewContext(workspaceEdits, context);
  const engine = context.globalThis.CodeSpaceLspWorkspaceEdits;
  assert.ok(engine);
  const formatted = engine.applyTextEdits('const name="A";\r\nconsole.log(name);', [
    { range: { start: { line: 1, character: 0 }, end: { line: 1, character: 0 } }, newText: '  ' },
    { range: { start: { line: 0, character: 15 }, end: { line: 0, character: 15 } }, newText: '\n' }
  ]);
  assert.equal(formatted, 'const name="A";\n\r\n  console.log(name);');
  assert.throws(() => engine.applyTextEdits('abcd', [
    { range: { start: { line: 0, character: 1 }, end: { line: 0, character: 3 } }, newText: 'x' },
    { range: { start: { line: 0, character: 2 }, end: { line: 0, character: 4 } }, newText: 'y' }
  ]), /overlapping or ambiguous/);
});

test('phase26: formatter remains approval-gated and is not classified as read-only', () => {
  const readOnly = block(approvals, 'const READONLY = new Set([', ']);');
  assert.doesNotMatch(readOnly, /'format_code'/);
  assert.match(bridge, /approve\('Format this file with its configured language server/);
});

test('phase26: formatter helper routes a real LSP result through the existing workspace transaction', async () => {
  const helper = block(marketplace, '// AI-facing formatter path:', 'async function androidLspAdvanced(feature)');
  const calls = [];
  const opened = new Set();
  const versions = new Map();
  const snapshots = new Map();
  let appliedEdit = null;
  let checkpointCount = 0;
  const context = {
    B: { info: { platform: 'android', root: '/workspace', workspaceKind: 'app-private', safWorkspace: false } },
    TextEncoder,
    tabs: [],
    androidLspOpenDocs: opened,
    androidLspDocumentVersions: versions,
    androidLspDocumentSnapshots: snapshots,
    editorGuardWorkspaceMutation: () => ({ ok: true }),
    androidLspLanguage: () => 'javascript',
    androidLspEnsureSession: async () => ({ id: 'lsp1', cwd: '/workspace' }),
    androidLspWaitResponse: async () => ({ result: [
      { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: '// formatted\n' }
    ] }),
    androidLspResourceUri: () => 'file:///workspace/src/app.js',
    androidLspApplyWorkspaceEdit: async (_session, edit) => {
      appliedEdit = edit;
      return { applied: true, synchronized: true, files: ['src/app.js'] };
    },
    ensureTurnCheckpoint: async () => { checkpointCount++; },
    bcall: async (endpoint, body) => {
      calls.push({ endpoint, body });
      if (endpoint === '/info') return { platform: 'android', root: '/workspace', workspaceKind: 'app-private', safWorkspace: false };
      if (endpoint === '/fs/read') return { content: 'const app = 1;\n' };
      if (endpoint === '/lsp/status') return { running: true, initialized: true, cwd: '/workspace' };
      if (endpoint === '/lsp/document/open') return { version: 1 };
      if (endpoint === '/lsp/formatting') return { requestId: 'request-1' };
      if (endpoint === '/lsp/document/close') return { closed: true };
      throw new Error('Unexpected endpoint: ' + endpoint);
    }
  };
  vm.runInNewContext(helper + '\nthis.formatFile = androidLspFormatWorkspaceFile;', context);
  const result = await context.formatFile('src/app.js', { tabSize: 4, insertSpaces: false });
  assert.equal(result.applied, true);
  assert.equal(result.synchronized, true);
  assert.equal(result.editCount, 1);
  assert.equal(result.language, 'javascript');
  assert.equal(checkpointCount, 1);
  assert.deepEqual(Object.keys(appliedEdit.changes), ['file:///workspace/src/app.js']);
  assert.equal(appliedEdit.changes['file:///workspace/src/app.js'][0].newText, '// formatted\n');
  assert.equal(calls.find(x => x.endpoint === '/lsp/formatting').body.tabSize, 4);
  assert.equal(calls.find(x => x.endpoint === '/lsp/formatting').body.insertSpaces, false);
  assert.ok(calls.some(x => x.endpoint === '/lsp/document/close'));
  assert.equal(opened.size, 0);
  assert.equal(versions.size, 0);
  assert.equal(snapshots.size, 0);
});

test('phase26: formatter helper fails closed for SAF without starting or querying an LSP server', async () => {
  const helper = block(marketplace, '// AI-facing formatter path:', 'async function androidLspAdvanced(feature)');
  let lspTouched = false;
  const context = {
    B: { info: { platform: 'android', root: 'saf://workspace', workspaceKind: 'saf', safWorkspace: true } },
    TextEncoder,
    tabs: [],
    editorGuardWorkspaceMutation: () => ({ ok: true }),
    bcall: async endpoint => endpoint === '/info'
      ? { platform: 'android', root: 'saf://workspace', workspaceKind: 'saf', safWorkspace: true }
      : (lspTouched = true, {})
  };
  vm.runInNewContext(helper + '\nthis.formatFile = androidLspFormatWorkspaceFile;', context);
  await assert.rejects(() => context.formatFile('src/app.js'), /SAF workspaces are not supported/);
  assert.equal(lspTouched, false);
});

test('phase26: formatter refuses dirty or stale editor state before reading or contacting LSP', async () => {
  const helper = block(marketplace, '// AI-facing formatter path:', 'async function androidLspAdvanced(feature)');
  const calls = [];
  const context = {
    B: { info: { platform: 'android', root: '/workspace', workspaceKind: 'app-private', safWorkspace: false } },
    editorGuardWorkspaceMutation: () => ({ ok: false, error: 'Save or reload the dirty editor first' }),
    bcall: async endpoint => {
      calls.push(endpoint);
      if (endpoint === '/info') return { platform: 'android', root: '/workspace', workspaceKind: 'app-private', safWorkspace: false };
      throw new Error('Unexpected endpoint: ' + endpoint);
    }
  };
  vm.runInNewContext(helper + '\nthis.formatFile = androidLspFormatWorkspaceFile;', context);
  await assert.rejects(() => context.formatFile('src/app.js'), /Save or reload the dirty editor first/);
  assert.deepEqual(calls, ['/info']);
});

test('phase26: formatter rejects a language-server session bound to another workspace before requesting formatting', async () => {
  const helper = block(marketplace, '// AI-facing formatter path:', 'async function androidLspAdvanced(feature)');
  const calls = [];
  const context = {
    B: { info: { platform: 'android', root: '/workspace', workspaceKind: 'app-private', safWorkspace: false } },
    TextEncoder,
    tabs: [],
    editorGuardWorkspaceMutation: () => ({ ok: true }),
    androidLspLanguage: () => 'javascript',
    androidLspEnsureSession: async () => ({ id: 'old-lsp', cwd: '/another-workspace' }),
    bcall: async (endpoint) => {
      calls.push(endpoint);
      if (endpoint === '/info') return { platform: 'android', root: '/workspace', workspaceKind: 'app-private', safWorkspace: false };
      if (endpoint === '/fs/read') return { content: 'const app = 1;\n' };
      throw new Error('Unexpected endpoint: ' + endpoint);
    }
  };
  vm.runInNewContext(helper + '\nthis.formatFile = androidLspFormatWorkspaceFile;', context);
  await assert.rejects(() => context.formatFile('src/app.js'), /belongs to a different workspace/);
  assert.deepEqual(calls, ['/info', '/fs/read']);
});

test('phase26: formatter reports successful save with failed LSP resynchronization as a warning state', async () => {
  const helper = block(marketplace, '// AI-facing formatter path:', 'async function androidLspAdvanced(feature)');
  const opened = new Set();
  const versions = new Map();
  const snapshots = new Map();
  const context = {
    B: { info: { platform: 'android', root: '/workspace', workspaceKind: 'app-private', safWorkspace: false } },
    TextEncoder,
    tabs: [],
    androidLspOpenDocs: opened,
    androidLspDocumentVersions: versions,
    androidLspDocumentSnapshots: snapshots,
    editorGuardWorkspaceMutation: () => ({ ok: true }),
    androidLspLanguage: () => 'javascript',
    androidLspEnsureSession: async () => ({ id: 'lsp1', cwd: '/workspace' }),
    androidLspWaitResponse: async () => ({ result: [
      { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: '// formatted\n' }
    ] }),
    androidLspResourceUri: () => 'file:///workspace/src/app.js',
    androidLspApplyWorkspaceEdit: async () => ({ applied: true, synchronized: false, files: ['src/app.js'] }),
    ensureTurnCheckpoint: async () => {},
    bcall: async endpoint => {
      if (endpoint === '/info') return { platform: 'android', root: '/workspace', workspaceKind: 'app-private', safWorkspace: false };
      if (endpoint === '/fs/read') return { content: 'const app = 1;\n' };
      if (endpoint === '/lsp/status') return { running: true, initialized: true, cwd: '/workspace' };
      if (endpoint === '/lsp/document/open') return { version: 1 };
      if (endpoint === '/lsp/formatting') return { requestId: 'request-1' };
      if (endpoint === '/lsp/document/close') return { closed: true };
      throw new Error('Unexpected endpoint: ' + endpoint);
    }
  };
  vm.runInNewContext(helper + '\nthis.formatFile = androidLspFormatWorkspaceFile;', context);
  const result = await context.formatFile('src/app.js');
  assert.equal(result.applied, true);
  assert.equal(result.synchronized, false);
});

test('phase26: LSP null formatting result is treated as no-op per protocol and does not create a checkpoint', async () => {
  const helper = block(marketplace, '// AI-facing formatter path:', 'async function androidLspAdvanced(feature)');
  const calls = [];
  let checkpointCount = 0;
  const opened = new Set();
  const versions = new Map();
  const snapshots = new Map();
  const context = {
    B: { info: { platform: 'android', root: '/workspace', workspaceKind: 'app-private', safWorkspace: false } },
    TextEncoder,
    tabs: [],
    androidLspOpenDocs: opened,
    androidLspDocumentVersions: versions,
    androidLspDocumentSnapshots: snapshots,
    editorGuardWorkspaceMutation: () => ({ ok: true }),
    androidLspLanguage: () => 'javascript',
    androidLspEnsureSession: async () => ({ id: 'lsp1', cwd: '/workspace' }),
    androidLspWaitResponse: async () => ({ result: null }),
    ensureTurnCheckpoint: async () => { checkpointCount++; },
    bcall: async endpoint => {
      calls.push(endpoint);
      if (endpoint === '/info') return { platform: 'android', root: '/workspace', workspaceKind: 'app-private', safWorkspace: false };
      if (endpoint === '/fs/read') return { content: 'const app = 1;\n' };
      if (endpoint === '/lsp/status') return { running: true, initialized: true, cwd: '/workspace' };
      if (endpoint === '/lsp/document/open') return { version: 1 };
      if (endpoint === '/lsp/formatting') return { requestId: 'request-1' };
      if (endpoint === '/lsp/document/close') return { closed: true };
      throw new Error('Unexpected endpoint: ' + endpoint);
    }
  };
  vm.runInNewContext(helper + '\nthis.formatFile = androidLspFormatWorkspaceFile;', context);
  const result = await context.formatFile('src/app.js');
  assert.equal(result.applied, true);
  assert.equal(result.unchanged, true);
  assert.equal(result.editCount, 0);
  assert.equal(checkpointCount, 0);
  assert.ok(calls.includes('/lsp/document/close'));
});
