'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '../..');
const editor = fs.readFileSync(path.join(root, 'codespace-core-3.18.4/src-js/15-editor.js'), 'utf8');
const bridge = fs.readFileSync(path.join(root, 'codespace-core-3.18.4/src-js/09-browser-bridge.js'), 'utf8');
const bundle = fs.readFileSync(path.join(root, 'codespace-core-3.18.4/js/app.js'), 'utf8');
const androidBundle = fs.readFileSync(path.join(root, 'app/src/main/assets/codespace-web/js/app.js'), 'utf8');

test('phase23: editor mutation lease marks affected buffers pending and releases them', () => {
  assert.match(editor, /function editorAcquireWorkspaceLease\(targets, operation\)/);
  assert.match(editor, /if \(affected\.some\(t => t\.aiMutationPending\)\)/);
  assert.match(editor, /tab\.aiMutationPending = true/);
  assert.match(editor, /tab\.aiMutationPending = false/);
  assert.match(editor, /if \(tabs\.includes\(tab\)\) fileUI\(tab\)/);
});

test('phase23: active editor becomes read-only while an AI transaction owns its buffer', () => {
  assert.match(editor, /\$\('edTa'\)\.readOnly = !!t\.aiMutationPending/);
  assert.match(editor, /if \(t\.aiMutationPending\) \{ \$\('edTa'\)\.value = t\.text \|\| ''/);
  assert.match(editor, /if \(!t \|\| !t\.dirty \|\| t\.aiMutationPending\) return/);
  assert.match(editor, /fRevert'\)\.onclick = \(\) => \{ const t = activeFileTab\(\); if \(!t \|\| t\.aiMutationPending\) return/);
  assert.match(editor, /fReload'\)\.onclick = \(\) => \{ const t = activeFileTab\(\); if \(!t \|\| t\.aiMutationPending\) return/);
});

test('phase23: multi_edit acquires lease after final guard and releases in finally', () => {
  const start = bridge.indexOf("case 'multi_edit':");
  const end = bridge.indexOf("case 'rename_symbol':", start);
  assert.ok(start >= 0 && end > start);
  const block = bridge.slice(start, end);
  assert.ok(block.indexOf('finalEditorGuard') < block.indexOf('editorAcquireWorkspaceLease'));
  assert.match(block, /try \{/);
  assert.match(block, /finally \{ lease\.release\(\); \}/);
  assert.match(block, /await bApproved\('\/fs\/editbatch'/);
});

test('phase23: canonical and Android generated bundles contain the editor lease integration', () => {
  for (const source of [bundle, androidBundle]) {
    assert.match(source, /function editorAcquireWorkspaceLease\(targets, operation\)/);
    assert.match(source, /finally \{ lease\.release\(\); \}/);
  }
  assert.equal(bundle, androidBundle);
});
