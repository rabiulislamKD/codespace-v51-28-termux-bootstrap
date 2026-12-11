'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const gradle = fs.readFileSync(path.join(root, 'app/build.gradle'), 'utf8');
const bashScript = fs.readFileSync(path.join(root, 'scripts/build-bash-android.sh'), 'utf8');

test('Android native build tasks share NDK candidates from all supported install roots', () => {
  assert.match(gradle, /\['ANDROID_NDK_HOME',\s*'ANDROID_NDK_ROOT'\]/);
  assert.match(gradle, /addPtyNdkTree\(sdkRootValue\)/);
  assert.match(gradle, /new File\(root, 'ndk'\)/);
  assert.match(gradle, /new File\(toolchainRoot,\s*'android-ndk'\)/);
  assert.match(gradle, /localPropertiesFile = rootProject\.file\('local\.properties'\)/);
  assert.match(gradle, /def bashNdkRoot = ptyNdkRoots\.find/);
  assert.match(gradle, /new File\(candidate,\s*'toolchains\/llvm'\)\.isDirectory\(\)/);
});

test('Bash packaging uses the resolved NDK instead of checking only ANDROID_NDK_HOME', () => {
  const taskStart = gradle.indexOf("tasks.register('prepareBashRuntime')");
  assert.notEqual(taskStart, -1);
  const task = gradle.slice(taskStart);
  assert.match(task, /bashNdkRoot != null/);
  assert.match(task, /environment\s+'ANDROID_NDK_HOME',\s*bashNdkRoot\.absolutePath/);
  assert.doesNotMatch(task, /Skipping bundled Bash runtime:[^\n]*ANDROID_NDK_HOME/);
  assert.doesNotMatch(task, /System\.getenv\('ANDROID_NDK_HOME'\)\s*$/m);
});

test('Bash cross-compile script accepts both standard NDK environment variable names', () => {
  assert.match(bashScript, /NDK="\$\{ANDROID_NDK_HOME:-\$\{ANDROID_NDK_ROOT:-\}\}"/);
  assert.match(bashScript, /\$NDK\/toolchains\/llvm/);
});

test('Android package ABI remains intentionally ARM64-only', () => {
  assert.match(gradle, /abiFilters\s+'arm64-v8a'/);
});
