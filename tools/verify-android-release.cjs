'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Parse and validate the Android release identity in app/build.gradle.
 *
 * CodeSpace's v51 release series reserves versionCode 31870 + patch number
 * (for example v51.21 -> 31891 and v51.28 -> 31898). Fail closed if a future
 * release changes the versioning scheme; update this policy deliberately.
 */
function parseAndroidRelease(gradleText) {
  if (typeof gradleText !== 'string') return null;
  const codeMatch = /^\s*versionCode\s+(\d+)\s*$/m.exec(gradleText);
  const nameMatch = /^\s*versionName\s+'([^']+)'\s*$/m.exec(gradleText);
  if (!codeMatch || !nameMatch) return null;

  const versionCode = Number(codeMatch[1]);
  const versionName = nameMatch[1];
  const versionMatch = /^(\d+)\.(\d+)\.(\d+)-android-v(\d+)\.(\d+)$/.exec(versionName);
  if (!Number.isSafeInteger(versionCode) || versionCode <= 0 || !versionMatch) return null;

  const androidMajor = Number(versionMatch[4]);
  const androidPatch = Number(versionMatch[5]);
  if (!Number.isSafeInteger(androidMajor) || !Number.isSafeInteger(androidPatch)) return null;

  // Current v51 release-code mapping, explicitly checked rather than inferred.
  // Unknown release families fail closed until their code mapping is reviewed.
  if (androidMajor !== 51 || versionCode !== 31870 + androidPatch) return null;

  return { versionCode, versionName, androidMajor, androidPatch };
}

function readAndroidRelease(projectRoot) {
  try {
    const gradleText = fs.readFileSync(path.join(projectRoot, 'app', 'build.gradle'), 'utf8');
    return parseAndroidRelease(gradleText);
  } catch (_) {
    return null;
  }
}

function isValidAndroidRelease(projectRoot) {
  return readAndroidRelease(projectRoot) !== null;
}

module.exports = { parseAndroidRelease, readAndroidRelease, isValidAndroidRelease };
