'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const main = read('app/src/main/java/com/codespace/android/MainActivity.kt');
const nodeService = read('app/src/main/java/com/codespace/android/NodeRuntimeService.kt');
const nodeCpp = read('app/src/main/cpp/native-node.cpp');
const nodeRunner = read('app/src/main/cpp/native-node-runner.cpp');
const ptyKt = read('app/src/main/java/com/codespace/android/NativePty.kt');
const ptyCpp = read('app/src/main/cpp/native-pty.cpp');
const bashKt = read('app/src/main/java/com/codespace/android/AndroidBashRuntime.kt');
const pythonKt = read('app/src/main/python/codespace_runtime.py');
const antigemKt = read('app/src/main/java/com/codespace/android/AndroidAntiGemOpenCodeBridge.kt');
const manifest = read('app/src/main/AndroidManifest.xml');
const gradle = read('app/build.gradle');
const cmake = read('app/src/main/cpp/CMakeLists.txt');

const ptyNames = [
  'startWithEnv', 'read', 'write', 'resize', 'waitForExit',
  'stop', 'signal', 'closeFd', 'stopProcessGroup'
];

test('Phase 15: Node JNI declarations and native exports remain paired', () => {
  for (const name of ['nativeStartNode', 'nativeStopNodeProcessGroup']) {
    assert.match(nodeService, new RegExp(`external fun ${name}\\(`));
    assert.match(nodeCpp, new RegExp(`Java_com_codespace_android_NodeRuntimeService_${name}\\(`));
  }
  assert.match(nodeService, /System\.loadLibrary\("node"\)\s*System\.loadLibrary\("codespace_node"\)/);
  assert.match(manifest, /android:name="\.NodeRuntimeService"[^>]*android:process=":node_runtime"/);
  assert.match(cmake, /target_link_libraries\(codespace_node PRIVATE node/);
});

test('Phase 15: Node runner is an executable ELF entry point linked to the same Node runtime', () => {
  assert.match(nodeRunner, /int main\(int argc, char\* argv\[\]\)/);
  assert.match(nodeRunner, /node::Start\(argc, argv\)/);
  assert.match(cmake, /add_executable\(codespace_node_runner native-node-runner\.cpp\)/);
  assert.match(cmake, /OUTPUT_NAME "codespace-node-runner"/);
  assert.match(cmake, /SUFFIX "\.so"/);
  assert.match(cmake, /target_link_libraries\(codespace_node_runner PRIVATE node/);
  assert.match(nodeService, /runner\.isFile && runner\.canExecute\(\)/);
});

test('Phase 15: native startup crashes without a PID are reconciled after a bounded grace period', () => {
  const start = main.indexOf('private fun reconcileNodeRuntimeProcessExit');
  assert.ok(start >= 0, 'process reconciliation helper must exist');
  const helper = main.slice(start, start + 1800);
  assert.match(helper, /optString\("status"\) != "running"/);
  assert.match(helper, /now - startedAt < 5_000L/);
  assert.match(helper, /runningAppProcesses/);
  assert.match(helper, /\?: return state/);
  assert.match(helper, /processName == "\$packageName:node_runtime"/);
  assert.match(helper, /native library loading and JNI compatibility/);
  assert.match(main, /state = reconcileNodeRuntimeProcessExit\(id, readNodeStatus\(id\)\)/);
  assert.match(main, /val state = reconcileNodeRuntimeProcessExit\(id, readNodeStatus\(id\)\)/);
  assert.match(main, /\.put\(\"stdout\", stdout\)\.put\(\"stderr\", stderr\)/);
  assert.doesNotMatch(main, /state\.optLong\("pid", 0L\) > 0L\)\s*\{\s*val am = getSystemService\(ACTIVITY_SERVICE\)/);
});

test('Phase 15: Node readiness checks required packaged libraries without loading Node in the UI process', () => {
  assert.match(main, /private fun nodeNativeLibrariesMissing\(\): List<String>/);
  assert.match(main, /listOf\("libnode\.so", "libcodespace_node\.so"\)/);
  assert.match(main, /val nodeNativeArtifactsReady = missingNodeNativeLibraries\.isEmpty\(\)/);
  assert.match(main, /nativeLoadValidation/);
  assert.match(main, /val missingNativeLibraries = nodeNativeLibrariesMissing\(\)/);
  assert.match(main, /Node\.js native runtime is unavailable/);
  assert.match(main, /val nodeReady = node\.optBoolean\("executionAvailable", false\)/);
  assert.match(main, /child-process support is reported separately/);
  assert.match(main, /supportsChildProcesses", nodeRunnerReady/);
});

test('Phase 15: PTY Kotlin methods and C++ JNI exports match one-to-one', () => {
  for (const name of ptyNames) {
    assert.match(ptyKt, new RegExp(`(?:fun|external fun) ${name}\\(`), `Kotlin PTY method ${name}`);
    assert.match(ptyCpp, new RegExp(`Java_com_codespace_android_NativePty_${name}\\(`), `C++ PTY export ${name}`);
  }
  assert.match(ptyKt, /System\.loadLibrary\("codespace_pty"\)/);
  assert.match(main, /private fun nativePtyStatus\(\): Pair<Boolean, String> = try/);
  assert.match(main, /NativePty\.startWithEnv\("", "", "", "", 0, 0, ""\)/);
});

test('Phase 15: Bash installation verifies the asset before atomic publication', () => {
  assert.match(bashKt, /sha256\(temp\) != expected/);
  assert.match(bashKt, /temp\.setExecutable\(true, true\)/);
  assert.match(bashKt, /Os\.rename\(temp\.absolutePath, target\.absolutePath\)/);
  assert.match(bashKt, /target\.canExecute\(\)/);
  assert.match(main, /AndroidBashRuntime\.ensureInstalled\(applicationContext, filesDir\)/);
});

test('Phase 15: Chaquopy startup readiness is distinct from the Python execution helper', () => {
  assert.match(main, /if \(!Python\.isStarted\(\)\) Python\.start\(AndroidPlatform/);
  assert.match(main, /pythonReady = true/);
  assert.match(main, /if \(!pythonReady\) throw IllegalStateException/);
  assert.match(pythonKt, /executionBoundary.*Android app UID; not an OS-level project sandbox/);
  assert.match(gradle, /version = '3\.13'/);
});

test('Phase 15: AntiGem bridge stages only its pinned asset and verifies the installed executable', () => {
  assert.match(antigemKt, /private const val ASSET = "antigem-opencode\/libcodespace_opencode_bridge\.so"/);
  assert.match(antigemKt, /if \(assetSha != BIN_SHA256\)/);
  assert.match(antigemKt, /chmod 0700/);
  assert.match(antigemKt, /sha256sum/);
  assert.match(antigemKt, /mv -f/);
});

test('Phase 15: Android packaging remains ARM64-only with extracted native libraries', () => {
  assert.match(gradle, /abiFilters 'arm64-v8a'/);
  assert.match(gradle, /useLegacyPackaging = true/);
  assert.match(manifest, /android:extractNativeLibs="true"/);
  assert.match(gradle, /verifyPackagedAndroidApk/);
  assert.match(gradle, /verifyAndroidNativeElfAlignment/);
});
