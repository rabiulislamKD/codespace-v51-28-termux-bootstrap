'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '../..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const tools = read('codespace-core-3.18.4/src-js/08-tools.js');
const bridge = read('codespace-core-3.18.4/src-js/09-browser-bridge.js');
const client = read('codespace-core-3.18.4/src-js/03-bridge-client.js');
const approvals = read('codespace-core-3.18.4/src-js/07-meters-approvals.js');
const activity = read('app/src/main/java/com/codespace/android/MainActivity.kt');
const host = read('app/src/main/java/com/codespace/android/AndroidLanguageServerHost.kt');

test('phase25: LSP diagnostics is registered as a read-only AI tool', () => {
  assert.match(tools, /name: 'lsp_diagnostics'/);
  assert.match(tools, /dev: \['run_tests', 'lsp_diagnostics'/);
  assert.match(approvals, /READONLY = new Set\(\[[\s\S]*?'lsp_diagnostics'/);
});

test('phase25: tool reads only running LSP sessions and never starts a server', () => {
  const handler = bridge.slice(bridge.indexOf("case 'lsp_diagnostics'"), bridge.indexOf("case 'get_diagnostics'"));
  assert.ok(handler.length > 0);
  assert.match(handler, /bcall\('\/info'/);
  assert.match(handler, /workspaceRoot\.startsWith\('saf:\/\/'\)/);
  assert.match(handler, /String\(s\.cwd \|\| ''\) === workspaceRoot/);
  assert.match(handler, /bcall\('\/lsp\/list'/);
  assert.match(handler, /s\.running/);
  assert.match(handler, /bcall\('\/lsp\/diagnostics'/);
  assert.doesNotMatch(handler, /\/lsp\/start|\/lsp\/autostart|document\/open|\/run/);
});

test('phase25: Android bridge routes LSP through the existing local-file device adapter', () => {
  assert.ok(client.includes('const CS_LOCAL_FILE_EP = /^\\/(info|ai\\/background'));
  assert.ok(client.includes('lsp\\/[a-z0-9/_-]+'));
  assert.match(client, /CS_LOCAL_FILE_EP\.test\(pathname\)/);
  assert.match(client, /window\.CodeSpaceNative\.hasLocalWorkspace\(\)/);
});

test('phase25: native API exposes LSP list and diagnostics endpoints', () => {
  assert.match(activity, /"\/lsp\/list" -> AndroidLanguageServerHost\.list\(\)/);
  assert.match(activity, /"\/lsp\/diagnostics" -> AndroidLanguageServerHost\.diagnostics/);
});

test('phase25: diagnostics are sourced from actual publishDiagnostics notifications', () => {
  assert.match(host, /textDocument\/publishDiagnostics/);
  assert.match(host, /fun diagnostics\(id: String, uri: String\? = null\)/);
  assert.match(host, /"items", out\)\.put\("count", out\.length\(\)\)/);
});

test('phase25: diagnostic severity and source locations are formatted for the agent', () => {
  assert.match(bridge, /1: 'ERROR', 2: 'WARNING', 3: 'INFO', 4: 'HINT'/);
  assert.match(bridge, /Number\(start\.line \|\| 0\) \+ 1/);
  assert.match(bridge, /Output bounded; some sessions or findings may be omitted/);
  assert.match(bridge, /This is not proof that the project is error-free/);
  assert.match(bridge, /publishedDocuments && total === 0 \? 'ok' : 'warn'/);
});
