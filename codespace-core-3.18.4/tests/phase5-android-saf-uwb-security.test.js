'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..', '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const helper = path.join(root, 'app/src/main/java/com/codespace/android/SafWorkspacePath.java');
const harness = path.join(__dirname, 'java', 'SafWorkspacePathHarness.java');
const protocol = read('app/src/main/java/com/codespace/android/UWBProtocol.kt');
const operations = read('app/src/main/java/com/codespace/android/UWBFileOperations.kt');
const service = read('app/src/main/java/com/codespace/android/UWBBridgeService.kt');
const handler = read('app/src/main/java/com/codespace/android/UWBMessageHandler.kt');
const manifest = read('app/src/main/AndroidManifest.xml');

function runJavaHelper(t) {
  const javac = spawnSync('javac', ['-version'], { encoding: 'utf8' });
  const java = spawnSync('java', ['-version'], { encoding: 'utf8' });
  if (javac.status !== 0 || java.status !== 0) return t.skip('Host JDK compiler/runtime unavailable');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'codespace-saf-path-'));
  try {
    const compile = spawnSync('javac', ['-Xlint:all', '-d', out, helper, harness], { encoding: 'utf8', timeout: 30000 });
    assert.equal(compile.status, 0, 'javac failed:\n' + compile.stdout + compile.stderr);
    const result = spawnSync('java', ['-cp', out, 'com.codespace.android.SafWorkspacePathHarness'], { encoding: 'utf8', timeout: 30000 });
    assert.equal(result.status, 0, 'production path helper failed:\n' + result.stdout + result.stderr);
    assert.match(result.stdout, /25\/25 checks passed/);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
}

test('phase5: production SAF path helper preserves saf://workspace and rejects traversal', runJavaHelper);

test('phase5: UWB path operations use the shared virtual-root parser at every path boundary', () => {
  assert.match(protocol, /fun isSafePath\(path: String, workspaceRoot: String\): Boolean = SafWorkspacePath\.isSafe\(path\)/);
  assert.match(protocol, /fun normalizePath\(path: String\): String = SafWorkspacePath\.normalize\(path\)/);
  assert.match(operations, /SafWorkspacePath\.relativePath\(normalized\)/);
  assert.match(operations, /fun resolvePath\(path: String\): DocumentFile[\s\S]{0,900}SafWorkspacePath\.relativePath/);
  assert.match(operations, /private fun getParentAndName\([\s\S]{0,550}SafWorkspacePath\.relativePath/);
  assert.match(operations, /fun resolvePath\(path: String\): DocumentFile \{\s*if \(path\.isEmpty\(\) \|\| path == "\."\) return safRoot\s*require\(UWBProtocol\.isSafePath\(path, ""\)\)/);
  assert.match(operations, /optInt\("maxDepth", 3\)\.coerceIn\(0, maxDirectoryDepth\)/);
  assert.match(handler, /maxWatchEntries = 2_000/);
  assert.match(handler, /maxWatchDepth = 16/);
  assert.match(handler, /if \(result\.size >= maxWatchEntries \|\| depth > maxWatchDepth\) return/);
  assert.match(handler, /Too many batch operations:[\s\S]{0,120}MAX_BATCH_OPS/);
  assert.match(handler, /put\(UWBProtocol\.Capability\.STREAM, true\)/);
  assert.match(handler, /put\("maxConcurrentStreams", UWBProtocol\.Limits\.MAX_CONCURRENT_STREAMS\)/);
  assert.match(handler, /Semaphore\(UWBProtocol\.Limits\.MAX_CONCURRENT_STREAMS\)/);
  assert.match(protocol, /const val MAX_WATCHERS = 4/);
  assert.match(handler, /maxWatchers = UWBProtocol\.Limits\.MAX_WATCHERS/);
});

test('phase5: long-lived UWB device token is absent from status payloads and broadcasts are package-scoped', () => {
  const broadcastBlock = service.match(/private fun sendStatusBroadcast\(\)[\s\S]*?\n    \}/)?.[0];
  const statusBlock = service.match(/fun getStatus\(\): JSONObject = JSONObject\(\)\.apply \{[\s\S]*?\n    \}/)?.[0];
  assert.ok(broadcastBlock, 'status broadcast method must exist');
  assert.ok(statusBlock, 'status method must exist');
  assert.doesNotMatch(broadcastBlock, /deviceToken|getDeviceToken\(\)/);
  assert.match(broadcastBlock, /\.setPackage\(packageName\)/);
  assert.doesNotMatch(statusBlock, /deviceToken|getDeviceToken\(\)/);
  assert.match(manifest, /service android:name=".UWBBridgeService" android:exported="false"/);
});

test('phase5: destructive UWB rename/delete fail closed without an interactive native approval callback', () => {
  assert.match(operations, /requestApprovalSync\("Move or rename",[\s\S]{0,150}requireInteractive = true\)/);
  assert.match(operations, /requestApprovalSync\("Delete \$\{if \(doc\.isDirectory\)[\s\S]{0,180}requireInteractive = true\)/);
  assert.match(operations, /approvalCallback \?: return !requireInteractive/);
  assert.match(operations, /headless UWB bridge denies it/);
  assert.match(handler, /put\(UWBProtocol\.Permission\.DESTRUCTIVE, "ask"\)/);
});

test('phase6: stream_file is wired end-to-end with bounded chunking and backpressure', () => {
  assert.match(read('app/src/main/java/com/codespace/android/UWBProtocol.kt'), /const val STREAM_FILE = "stream_file"/);
  assert.match(operations, /fun streamFile\(/);
  assert.match(handler, /UWBProtocol\.Method\.STREAM_FILE\s*->\s*handleStreamFile/);
  assert.match(read('codespace-core-3.18.4/src-js/uwb-connector.js'), /streamFile: \(path, options = \{\}, signal = null\) => call\('stream_file'/);
  assert.match(handler, /queuedBytes\.get\(\) > 512L \* 1024L/);
  assert.match(operations, /chunkSize.*coerceIn\(4 \* 1024, 64 \* 1024\)/s);
});
