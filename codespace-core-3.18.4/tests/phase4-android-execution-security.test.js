'use strict';
/* Phase 4: isolate run_js from WebView native frames and enforce native sensitive-path approvals. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..', '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const runJsSource = read('codespace-core-3.18.4/src-js/09-browser-bridge.js');
const approvalsSource = read('codespace-core-3.18.4/src-js/07-meters-approvals.js');
const toolsSource = read('codespace-core-3.18.4/src-js/08-tools.js');
const mainSource = read('app/src/main/java/com/codespace/android/MainActivity.kt');
const sensitiveJava = path.join(root, 'app/src/main/java/com/codespace/android/WorkspaceSensitivePath.java');
const harnessJava = path.join(__dirname, 'java', 'WorkspaceSensitivePathHarness.java');

function workerSourceFromApp() {
  const match = runJsSource.match(/function createRunJsWorkerSource\(\) \{[\s\S]*?return `([\s\S]*?)`;\n\}/);
  assert.ok(match, 'createRunJsWorkerSource() must return the isolated worker program');
  assert.doesNotMatch(match[1], /\$\{/, 'worker source must not interpolate app state or native bridge data');
  return vm.runInNewContext('`' + match[1] + '`');
}

function getRunJsWithMocks(options = {}) {
  let script = '';
  let worker;
  const revoked = [];
  const timers = new Map();
  let nextTimer = 1;
  class FakeBlob {
    constructor(parts) { this.source = parts.join(''); }
  }
  class FakeWorker {
    constructor(url) { this.url = url; this.terminated = false; worker = this; }
    postMessage(data) {
      if (options.neverRespond) return;
      queueMicrotask(async () => {
        const workerSelf = { postMessage: result => { if (worker.onmessage) worker.onmessage({ data: result }); } };
        const context = vm.createContext({ self: workerSelf });
        vm.runInContext(script, context, { timeout: 1000 });
        await workerSelf.onmessage({ data });
      });
    }
    terminate() { this.terminated = true; }
  }
  const urlApi = {
    createObjectURL(blob) { script = blob.source; return 'blob:codespace-test-worker'; },
    revokeObjectURL(url) { revoked.push(url); }
  };
  const context = {
    Worker: FakeWorker,
    Blob: FakeBlob,
    URL: urlApi,
    setTimeout(callback, ms) { const id = nextTimer++; timers.set(id, { callback, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    createRunJsWorkerSource: workerSourceFromApp
  };
  const runJsMatch = runJsSource.match(/function runJs\(code\) \{[\s\S]*?\n\}/);
  assert.ok(runJsMatch, 'runJs() should be present');
  const runJs = vm.runInNewContext('(' + runJsMatch[0] + ')', vm.createContext(context));
  return { runJs, get worker() { return worker; }, revoked, timers, get script() { return script; } };
}

test('phase4: run_js executes in a Worker, not an iframe in the native-bridge WebView', () => {
  const start = runJsSource.indexOf('function runJs(code) {');
  const end = runJsSource.indexOf('\n\nasync function execTool', start);
  const impl = runJsSource.slice(start, end);
  assert.match(impl, /new Worker\(objectUrl\)/);
  assert.match(impl, /new Blob\(\[createRunJsWorkerSource\(\)\]/);
  assert.doesNotMatch(impl, /createElement\(['"]iframe['"]\)|\.sandbox\s*=|srcdoc|parent\.postMessage/);
  assert.match(runJsSource, /worker\.terminate\(\)/);
  assert.match(runJsSource, /revokeObjectURL\(objectUrl\)/);
  assert.match(toolsSource, /run_js'[\s\S]{0,260}isolated Web Worker[\s\S]{0,180}hard 10-second timeout[\s\S]{0,120}Ask mode prompts/);
});

test('phase4: Worker execution preserves async return values and captured console output without Window/native bridge globals', async () => {
  const env = getRunJsWithMocks();
  const output = await env.runJs('console.log("worker-log", 7); return await Promise.resolve({answer: 42, window: typeof window, document: typeof document, bridge: typeof self.CodeSpaceNative});');
  assert.match(output, /worker-log 7/);
  assert.match(output, /"answer":42/);
  assert.match(output, /"window":"undefined"/);
  assert.match(output, /"document":"undefined"/);
  assert.match(output, /"bridge":"undefined"/);
  assert.equal(env.worker.terminated, true);
  assert.deepEqual(env.revoked, ['blob:codespace-test-worker']);
  assert.match(output, /worker-log 7\nreturn:/);
});

test('phase4: run_js catches worker exceptions, caps input/output and enforces a hard terminating timeout', async () => {
  const normal = getRunJsWithMocks();
  assert.match(await normal.runJs('throw new Error("expected failure")'), /Error: expected failure/);
  assert.equal(normal.worker.terminated, true);

  const noResponse = getRunJsWithMocks({ neverRespond: true });
  const pending = noResponse.runJs('while (true) {}');
  const [, timer] = [...noResponse.timers.entries()][0];
  assert.equal(timer.ms, 10000);
  timer.callback();
  assert.equal(await pending, 'Timed out after 10 seconds');
  assert.equal(noResponse.worker.terminated, true);
  assert.deepEqual(noResponse.revoked, ['blob:codespace-test-worker']);
  assert.match(await noResponse.runJs('x'.repeat(100001)), /100 KB limit/);
  assert.equal(noResponse.worker.terminated, true);
});

test('phase4: web and native approval classifiers recognize the same credential/private-key path families', () => {
  const declaration = approvalsSource.match(/const isSensitivePath = (.*);/);
  assert.ok(declaration, 'web sensitive-path predicate must exist');
  const isSensitivePath = vm.runInNewContext('(' + declaration[1] + ')');
  const sensitive = [
    '.env', '.env.production', 'config/.git/config', '.ssh/id_ed25519', '.aws/credentials',
    '.azure/credentials.json', '.npmrc', '.pypirc', 'credential.json', 'secrets.yaml',
    'keys/id_rsa.pub', 'deploy/server.pem', 'certs/client.key', 'deploy/client.p12', 'deploy/client.pfx'
  ];
  for (const value of sensitive) assert.equal(isSensitivePath(value), true, value);
  for (const value of ['README.md', 'src/main.kt', 'npmrc', 'mycredentials.json', 'id_rsa_backup.txt', '.gitignore']) {
    assert.equal(isSensitivePath(value), false, value);
  }
  assert.match(mainSource, /routine && !WorkspaceSensitivePath\.isSensitive\(path\)/,
    'smart-mode native auto-approval must exclude sensitive targets');
  assert.match(mainSource, /"all" -> \{ phase14RecordApproval\(action, "AUTO_ALLOW_ALL"\); return true \}/,
    'explicit user-selected all mode keeps its documented semantics');
});

test('phase4: production native WorkspaceSensitivePath helper passes executable Java cases', t => {
  const javac = spawnSync('javac', ['-version'], { encoding: 'utf8' });
  const java = spawnSync('java', ['-version'], { encoding: 'utf8' });
  if (javac.status !== 0 || java.status !== 0) return t.skip('JDK compiler/runtime are not available in this host');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'codespace-sensitive-path-'));
  try {
    const compile = spawnSync('javac', ['-Xlint:all', '-d', out, sensitiveJava, harnessJava], { encoding: 'utf8', timeout: 30000 });
    assert.equal(compile.status, 0, 'javac failed:\n' + compile.stdout + compile.stderr);
    const run = spawnSync('java', ['-cp', out, 'WorkspaceSensitivePathHarness'], { encoding: 'utf8', timeout: 30000 });
    assert.equal(run.status, 0, 'native path classifier harness failed:\n' + run.stdout + run.stderr);
    assert.match(run.stdout, /27\/27 checks passed/);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});
