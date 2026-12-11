'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { parseAndroidRelease, readAndroidRelease, isValidAndroidRelease } = require('../../tools/verify-android-release.cjs');

const root = path.resolve(__dirname, '..', '..');

test('Android release metadata parses the actual Gradle declaration', () => {
  const release = readAndroidRelease(root);
  assert.ok(release, 'app/build.gradle must contain a valid Android release identity');
  assert.equal(release.versionCode, 31870 + release.androidPatch);
  assert.match(release.versionName, /-android-v51\.\d+$/);
  assert.equal(isValidAndroidRelease(root), true);
});

test('v51 version code and patch suffix must remain consistent', () => {
  assert.deepEqual(parseAndroidRelease("versionCode 31898\nversionName '3.19.1-android-v51.28'\n"), {
    versionCode: 31898,
    versionName: '3.19.1-android-v51.28',
    androidMajor: 51,
    androidPatch: 28
  });
  assert.equal(parseAndroidRelease("versionCode 31895\nversionName '3.19.1-android-v51.28'\n"), null);
  assert.equal(parseAndroidRelease("versionCode 31898\nversionName '3.19.1-android-v51.25'\n"), null);
  assert.equal(parseAndroidRelease("versionCode 32800\nversionName '3.20.0-android-v52.1'\n"), null, 'a new release family must be reviewed explicitly');
});

test('malformed or missing Android release metadata fails closed', () => {
  assert.equal(parseAndroidRelease('versionCode 31898\n'), null);
  assert.equal(parseAndroidRelease("versionCode nope\nversionName '3.19.1-android-v51.28'\n"), null);
  assert.equal(parseAndroidRelease("versionCode 0\nversionName '3.19.1-android-v51.28'\n"), null);
  assert.equal(parseAndroidRelease("versionCode 31898\nversionName '3.19.1'\n"), null);
});
