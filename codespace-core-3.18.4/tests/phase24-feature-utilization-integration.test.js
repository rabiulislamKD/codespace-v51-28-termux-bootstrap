'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '../..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const tools = read('codespace-core-3.18.4/src-js/08-tools.js');
const bridge = read('codespace-core-3.18.4/src-js/09-browser-bridge.js');
const routing = read('codespace-core-3.18.4/src-js/03-bridge-client.js');
const approvals = read('codespace-core-3.18.4/src-js/07-meters-approvals.js');
const composer = read('codespace-core-3.18.4/src-js/19-activitybar-composer.js');
const repairEngine = read('codespace-core-3.18.4/src-js/30-antigem-phase12-engine.js');
const nativeBridge = read('codespace-core-3.18.4/src-js/29-antigem-native.js');
const android = read('app/src/main/java/com/codespace/android/MainActivity.kt');
const server = read('codespace-core-3.18.4/agent-server.js');
const bundle = read('codespace-core-3.18.4/js/app.js');
const androidBundle = read('app/src/main/assets/codespace-web/js/app.js');

function toolBlock(name) {
  const marker = "{ name: '" + name + "'";
  const start = tools.indexOf(marker);
  assert.notEqual(start, -1, `tool ${name} must be registered`);
  const end = tools.indexOf('\n', start);
  return tools.slice(start, end < 0 ? tools.length : end);
}

function switchBlock(name, nextName) {
  const start = bridge.indexOf("case '" + name + "':");
  const end = bridge.indexOf("case '" + nextName + "':", start + 1);
  assert.ok(start >= 0 && end > start, `dispatcher case ${name} must exist`);
  return bridge.slice(start, end);
}

test('Phase 24: existing Project Understanding scanner is registered as an AI codebase tool', () => {
  const block = toolBlock('project_understand');
  assert.match(block, /read-only project overview/i);
  assert.match(block, /active workspace only/i);
  assert.match(block, /does not execute commands/i);
});

test('Phase 24: Project Understanding dispatcher normalizes Android and Agent Server manifest shapes', () => {
  const block = switchBlock('project_understand', 'project_health_check');
  assert.match(block, /bcall\('\/project\/understand'/);
  assert.match(block, /Array\.isArray\(r\.manifests\) \? r\.manifests : Object\.keys\(r\.manifests/);
  for (const key of ['languageCounts', 'frameworks', 'entryCandidates', 'importantFiles', 'recommendedCommands', 'notes']) {
    assert.ok(block.includes(key), `report includes ${key}`);
  }
});

test('Phase 24: Android workspace-owned Project Understanding routes locally even with a remote AI backend', () => {
  assert.match(routing, /project\\\/understand\(\?:\\\/draft-memory\)\?/);
  assert.match(android, /"\/project\/understand"\s*->\s*localProjectUnderstand\(\)/);
  assert.match(android, /"\/project\/understand\/draft-memory"\s*->\s*localProjectUnderstandDraft\(\)/);
  assert.match(android, /private fun localProjectUnderstand\(\): JSONObject/);
});

test('Phase 24: Agent Server continues to expose the same read-only scanner', () => {
  assert.match(server, /case '\/project\/understand': return send\(res, 200, projectUnderstand\(\)\)/);
  assert.match(server, /function projectUnderstand\(\)/);
  assert.match(server, /return \{ok:true,root,scannedAt/);
});

test('Phase 24: Project Understanding is read-only, but autonomous repair remains a write-capable approved workflow', () => {
  const readOnly = approvals.match(/const READONLY = new Set\(\[([^\]]+)\]\)/);
  assert.ok(readOnly);
  assert.match(readOnly[1], /'project_understand'/);
  assert.doesNotMatch(readOnly[1], /'autonomous_repair'/);
  const block = toolBlock('autonomous_repair');
  assert.match(block, /explicitly asks to fix\/repair/i);
  assert.match(block, /exact repair plan for approval/i);
  assert.match(block, /fails closed/i);
});

test('Phase 24: autonomous repair is reachable through an AI tool without intercepting ordinary Termux OpenCode chat', () => {
  const block = switchBlock('autonomous_repair', 'run_tests');
  assert.match(block, /window\.runPhase12AutoRepair\(problem, \{\}, sig\)/);
  assert.match(block, /result\.engine === 'phase12-antigem'/);
  assert.match(block, /L\.bridgeUrl === 'codespace-native:\/\/local'/);
  assert.match(repairEngine, /window\.runPhase12AutoRepair = runPhase12AutoRepair/);
  assert.match(repairEngine, /runOpenCodeAntiGemNative\(cap\(prompt, 16000\), sess, signal \|\| null, \{ requireBridge: true \}\)/);
  assert.match(nativeBridge, /async function runOpenCodeAntiGemNative\(fullPrompt, sess, signal, options\)/);
  assert.match(nativeBridge, /if \(requireBridge\)[\s\S]*?bridge-required-unavailable[\s\S]*?cliFallbackSuppressed: true/);
  assert.match(nativeBridge, /bridge-required-failed[\s\S]*?cliFallbackSuppressed: true/);
  const start = composer.indexOf('async function runOpenCodeAndroidLocal(text, sess)');
  const end = composer.indexOf('\n}', start);
  assert.ok(start >= 0 && end > start);
  const ordinaryRoute = composer.slice(start, end);
  assert.doesNotMatch(ordinaryRoute, /phase12DetectIntent|runPhase12AutoRepair/);
  assert.match(ordinaryRoute, /runOpenCodeAndroidLocalOnce\(text, sess\)/);
});

test('Phase 24: Android Local unused-code analysis reuses the fresh code index and formatter fallback remains explicit after Phase 26 LSP integration', () => {
  const unused = switchBlock('find_unused_code', 'inspect_package');
  assert.match(unused, /build the code index first|index is stale|analysis incomplete/i);
  assert.match(unused, /Potentially unused declaration candidates/);
  assert.match(unused, /no absence-of-reference conclusion is being reported/i);
  const rebuildStart = android.indexOf('private fun localIndexRebuild(): JSONObject');
  const rebuildEnd = android.indexOf('private fun localIndexSearch(body: JSONObject)', rebuildStart);
  assert.ok(rebuildStart >= 0 && rebuildEnd > rebuildStart, 'existing code index rebuild implementation is present');
  const rebuild = android.slice(rebuildStart, rebuildEnd);
  assert.match(rebuild, /unreadableFiles\+\+/);
  assert.match(rebuild, /complete", !indexTruncated && unreadableFiles == 0 && rows\.length\(\) == supported\.size/);
  assert.match(rebuild, /supportedFileCount/);
  assert.match(android, /private fun localIndexUnusedSymbols\(\): JSONObject/);
  assert.match(android, /Older indexes did not record unreadable files/);
  assert.match(android, /index uses an older schema and cannot prove all source files were read/);
  assert.match(android, /"\/dev\/unused" -> localIndexUnusedSymbols\(\)/);
  assert.match(android, /if \(status\.optBoolean\("stale"\)\)/);
  assert.match(android, /index is partial; results would be unreliable/i);
  assert.match(android, /workspace changed while unused-code analysis was running/);
  assert.match(android, /Analysis incomplete: .*indexed source file\(s\) could not be read/);
  assert.match(android, /candidateCount >= 1200/);
  assert.doesNotMatch(android, /Unused-symbol analysis is not available in the Android Local workspace/);
  const format = switchBlock('format_code', 'dependency_analysis');
  assert.match(format, /if \(p18AndroidLocal\(\)\)/);
  assert.match(format, /androidLspFormatWorkspaceFile\(filePath/);
  assert.match(format, /Formatting unavailable in this workspace; no files were changed/);
  assert.ok(format.indexOf('p18AndroidLocal()') < format.indexOf("approve('Format code?"), 'Android Local uses its configured LSP formatter before the generic desktop formatter fallback');
  assert.match(android, /Formatting tools are not available in the Android Local workspace/);
});

test('Phase 24: Android Local dependency audit is not falsely presented as executed', () => {
  const block = switchBlock('dependency_analysis', 'find_unused_code');
  assert.match(block, /a\.audit && androidLocal[\s\S]*?bcall\('\/dev\/deps'/);
  assert.match(block, /Audit: NOT RUN/);
  assert.match(block, /npm audit is not implemented in Android Local/);
});

test('Phase 24: Android package inspection reuses the existing constrained official-registry client', () => {
  const block = switchBlock('inspect_package', 'project_understand');
  assert.match(block, /bcall\('\/ext\/package\/inspect'/);
  assert.match(android, /"\/ext\/package\/inspect" -> \{/);
  assert.match(android, /requestLocalApproval\("Inspect npm package metadata"/);
  const packageManager = read('app/src/main/java/com/codespace/android/AndroidNodePackageManager.kt');
  const start = packageManager.indexOf('fun inspectPackage(rawName: String)');
  const end = packageManager.indexOf('fun remove(root: File', start);
  assert.ok(start >= 0 && end > start, 'read-only package metadata inspector exists');
  const inspector = packageManager.slice(start, end);
  assert.match(inspector, /fetchMetadata\(name\)/);
  assert.match(inspector, /resolveVersion\(metadata, "latest"\)/);
  assert.match(inspector, /installScripts/);
  assert.match(inspector, /scriptsDisabledOnAndroid/);
  assert.match(inspector, /\.put\(\"description\"/);
  assert.doesNotMatch(inspector, /downloadTarball|installOne\(/, 'inspection must not download or install package content');
});


test('Phase 24: Phase 12 bridge-only mode suppresses Termux fallback while normal callers keep fallback', async () => {
  async function loadBridge({ running = false, modelThrows = false } = {}) {
    const state = { fallbackCalls: 0, logs: [] };
    const sandbox = {
      window: {},
      ocExecLog: (...args) => state.logs.push(args),
      currentOpenCodeModel: () => {
        if (modelThrows) throw new Error('model probe failed');
        return '';
      },
      runOpenCodeAndroidLocal: async (...args) => {
        state.fallbackCalls++;
        return { ok: true, state: 'CLI_FALLBACK', text: 'fallback sentinel', args };
      },
      ocLocalCall: async pathname => {
        if (pathname === '/opencode/bridge/status') return { running, openCodeRunning: running };
        if (pathname === '/opencode/bridge/start') return { ok: false, error: 'bridge not installed' };
        return { ok: true };
      },
      setTimeout,
      clearTimeout,
      Promise,
      Map,
      String,
      Number,
      Object,
      Array,
      JSON,
      RegExp
    };
    vm.createContext(sandbox);
    vm.runInContext(nativeBridge, sandbox);
    return { state, run: sandbox.window.runOpenCodeAntiGemNative };
  }

  const strict = await loadBridge();
  const unavailable = await strict.run('repair role prompt', {}, null, { requireBridge: true });
  assert.equal(unavailable.state, 'BRIDGE_UNAVAILABLE');
  assert.equal(strict.state.fallbackCalls, 0, 'bridge-required flow must not call the Termux CLI fallback');

  const ordinary = await loadBridge();
  const fallback = await ordinary.run('ordinary OpenCode prompt', {}, null);
  assert.equal(fallback.state, 'CLI_FALLBACK');
  assert.equal(ordinary.state.fallbackCalls, 1, 'ordinary callers retain the previous fallback path');

  const failedStrict = await loadBridge({ running: true, modelThrows: true });
  const failed = await failedStrict.run('repair role prompt', {}, null, { requireBridge: true });
  assert.equal(failed.state, 'FAILED');
  assert.equal(failedStrict.state.fallbackCalls, 0, 'pre-dispatch bridge failure must not fall through to Termux');
});

test('Phase 24: generated browser bundles are synchronized and include both integrations', () => {
  assert.equal(bundle, androidBundle);
  for (const source of [bundle, androidBundle]) {
    assert.match(source, /name: 'project_understand'/);
    assert.match(source, /name: 'autonomous_repair'/);
    assert.match(source, /window\.runPhase12AutoRepair\(problem, \{\}, sig\)/);
    assert.match(source, /Formatting unavailable in this workspace/);
  }
});
