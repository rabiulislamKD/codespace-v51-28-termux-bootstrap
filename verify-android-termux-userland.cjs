'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = __dirname;
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const userland = read('app/src/main/java/com/codespace/android/AndroidTermuxUserland.kt');
const activity = read('app/src/main/java/com/codespace/android/MainActivity.kt');
const pty = read('app/src/main/cpp/native-pty.cpp');
const html = read('app/src/main/assets/codespace-web/index.html');
const terminal = read('codespace-core-3.18.4/src-js/17-terminal.js');
const client = read('codespace-core-3.18.4/src-js/03-bridge-client.js');
const tools = read('codespace-core-3.18.4/src-js/08-tools.js');
const gradle = read('app/build.gradle');
const checks = [
  ['canonical prefix is derived from the application package', /\/data\/data\/\$\{context\.packageName\}\/files\/usr/.test(userland)],
  ['installer verifies SHA-256 and refuses non-HTTPS redirects', /SHA-256 mismatch/.test(userland) && /Only HTTPS redirects are allowed/.test(userland) && /too many redirects/i.test(userland)],
  ['installer blocks zip-slip and parses SYMLINKS.txt', /Unsafe bootstrap path/.test(userland) && /SYMLINKS\.txt/.test(userland) && /Os\.symlink\(/.test(userland)],
  ['installer stages then atomically publishes the prefix', /usr-staging/.test(userland) && /usr-old/.test(userland) && /staging\.renameTo\(finalRoot\)/.test(userland)],
  ['installer caps download and entry count', /600L \* 1024L \* 1024L/.test(userland) && /MAX_ZIP_ENTRIES = 40_000/.test(userland)],
  ['termux status and install routes are native', /"\/termux\/status"/.test(activity) && /"\/termux\/install"/.test(activity) && /requestLocalApproval\("Install built-in Termux userland"/.test(activity)],
  ['termux shell id resolves to the built-in bash', /"termux", "userland"/.test(activity) && /AndroidTermuxUserland\.shell\(this\)/.test(activity)],
  ['interactive and one-shot terminals use the userland environment', /AndroidTermuxUserland\.environment\(this, cacheDir\)/.test(activity) && (activity.match(/AndroidTermuxUserland\.environment\(this, cacheDir\)/g) || []).length >= 2],
  ['reserved environment variables remain blocked from user input', /"PATH", "HOME", "PWD", "TMPDIR", "LD_PRELOAD"/.test(activity) && /CODESPACE_TOOLS_BIN/.test(activity)],
  ['native PTY directly execs files/usr/bin shells', /builtin_termux_shell/.test(pty) && /strcmp\(shell_name, "bash"\) == 0 && !builtin_termux_shell/.test(pty)],
  ['targetSdk 28 permits app-private exec', /targetSdk 28/.test(gradle) && /execve\(\) of files in app-private storage/.test(gradle)],
  ['UI exposes Termux shell, install action and agent metadata', /id="termInstall"/.test(html) && /Termux \(built-in/.test(terminal) && /installTermuxUserland/.test(terminal) && /shell=termux/.test(tools)],
  ['termux routes are device-owned in remote AI mode', client.includes('termux\\/(status|install)')]
];
let failed = 0;
for (const [name, ok] of checks) { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); if (!ok) failed++; }
console.log(`\nAndroid Termux userland verification: ${checks.length - failed}/${checks.length} checks passed`);
process.exitCode = failed ? 1 : 0;
