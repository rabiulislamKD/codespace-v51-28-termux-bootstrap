'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const gradle = fs.readFileSync(path.join(root, 'app/build.gradle'), 'utf8');
const phase9 = fs.readFileSync(path.join(__dirname, 'phase9-android-16kb-elf-alignment.test.js'), 'utf8');
const termux = fs.readFileSync(path.join(root, 'app/src/main/java/com/codespace/android/AndroidTermuxNativePtyBuilder.kt'), 'utf8');
const bash = fs.readFileSync(path.join(root, 'scripts/build-bash-android.sh'), 'utf8');

test('final APK verification scans every packaged shared object after AGP packaging', () => {
  const start = gradle.indexOf('def verifyPackagedAndroidApk =');
  const end = gradle.indexOf("tasks.named('preBuild')", start);
  assert.notEqual(start, -1, 'final APK verifier exists');
  assert.ok(end > start, 'final APK verifier is defined before task wiring');
  const verifier = gradle.slice(start, end);
  assert.match(verifier, /new ZipFile\(apk\)/);
  assert.match(verifier, /!name\.endsWith\('\.so'\)/);
  assert.match(verifier, /codespace-runtime\/bash\/arm64-v8a\/bash/);
  assert.match(verifier, /requireAndroidElf16k\(extracted\)/);
  assert.match(verifier, /entry\.method == java\.util\.zip\.ZipEntry\.STORED/);
  assert.match(verifier, /'-P', '16'/);
});

test('AGP packageDebug/packageRelease tasks run final artifact verification', () => {
  assert.match(gradle, /task\.name\.startsWith\('package'\) && \(task\.name\.endsWith\('Debug'\) \|\| task\.name\.endsWith\('Release'\)\)/);
  assert.match(gradle, /task\.doLast\s*\{/);
  assert.match(gradle, /verifyPackagedAndroidApk\(it\)/);
  assert.match(gradle, /without exposing an APK output for final native verification/);
});

test('NDK r27 compatibility remains explicit and all local rebuild paths preserve 16 KB flags', () => {
  assert.match(gradle, /ndkVersion '27\.2\.12479018'/);
  assert.match(phase9, /max-page-size=16384/);
  assert.match(termux, /-Wl,-z,max-page-size=16384 -Wl,-z,common-page-size=16384/);
  assert.match(bash, /-Wl,-z,max-page-size=16384 -Wl,-z,common-page-size=16384/);
});
