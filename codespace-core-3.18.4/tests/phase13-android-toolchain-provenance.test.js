'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..', '..');
const builder = fs.readFileSync(path.join(root, 'scripts/build-antigem-opencode-android.sh'), 'utf8');
const patcherPath = path.join(root, 'scripts/patch-go-faccessat2.js');
const patcher = fs.readFileSync(patcherPath, 'utf8');
const goMod = fs.readFileSync(path.join(root, 'third_party/antigem-opencode/agy_ide_bridge/go.mod'), 'utf8');
const gradle = fs.readFileSync(path.join(root, 'app/build.gradle'), 'utf8');

function fixture(t, opcode = '241600b4', symbol = '00010000 T syscall.Faccessat') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codespace-go-toolchain-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binary = path.join(dir, 'go-tool');
  const bytes = Buffer.alloc(0x300);
  bytes.write('7f454c460201', 0, 'hex');
  bytes.writeUInt16LE(3, 16); // ET_DYN
  bytes.writeUInt16LE(183, 18); // EM_AARCH64
  bytes.writeBigUInt64LE(64n, 32); // e_phoff
  bytes.writeUInt16LE(56, 54); // e_phentsize
  bytes.writeUInt16LE(1, 56); // e_phnum
  bytes.writeUInt32LE(1, 64); // PT_LOAD
  bytes.writeUInt32LE(5, 68); // PF_R | PF_X
  bytes.writeBigUInt64LE(0x100n, 72); // p_offset
  bytes.writeBigUInt64LE(0x10000n, 80); // p_vaddr
  bytes.writeBigUInt64LE(0x200n, 96); // p_filesz
  bytes.writeBigUInt64LE(0x200n, 104); // p_memsz
  Buffer.from(opcode, 'hex').copy(bytes, 0x120); // symbol + 0x20
  fs.writeFileSync(binary, bytes);
  const nm = path.join(dir, 'llvm-nm');
  fs.writeFileSync(nm, `#!/bin/sh\nprintf '%s\\n' '${symbol}'\n`);
  fs.chmodSync(nm, 0o755);
  return { binary, nm };
}

function run(binary, nm, mode = 'optional') {
  return spawnSync(process.execPath, [patcherPath, binary, nm, mode], { encoding: 'utf8' });
}

test('Go ARM64 faccessat2 patch maps the symbol through PT_LOAD and applies only the reviewed opcode', t => {
  const { binary, nm } = fixture(t);
  const result = run(binary, nm, 'required');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(binary).subarray(0x120, 0x124).toString('hex'), 'b1000014');
  const repeat = run(binary, nm, 'required');
  assert.equal(repeat.status, 0, repeat.stderr);
  assert.match(repeat.stdout, /already patched/);
});

test('required Go command patch fails closed when syscall.Faccessat is absent', t => {
  const { binary, nm } = fixture(t, '241600b4', '00000000 T unrelated.Symbol');
  const result = run(binary, nm, 'required');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /required syscall\.Faccessat symbol is missing/);
});

test('optional Go helper without syscall.Faccessat is left unchanged', t => {
  const { binary, nm } = fixture(t, '241600b4', '00000000 T unrelated.Symbol');
  const before = fs.readFileSync(binary);
  const result = run(binary, nm, 'optional');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(fs.readFileSync(binary), before);
});

test('unexpected Go toolchain instruction is rejected without modifying the binary', t => {
  const { binary, nm } = fixture(t, 'ffffffff');
  const before = fs.readFileSync(binary);
  const result = run(binary, nm, 'required');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /unexpected syscall\.Faccessat opcode/);
  assert.deepEqual(fs.readFileSync(binary), before);
});


test('Go patch refuses a syscall instruction mapped only into a non-executable PT_LOAD', t => {
  const { binary, nm } = fixture(t);
  const bytes = fs.readFileSync(binary);
  bytes.writeUInt32LE(4, 68); // PF_R without PF_X
  fs.writeFileSync(binary, bytes);
  const before = fs.readFileSync(binary);
  const result = run(binary, nm, 'required');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /not file-backed by PT_LOAD/);
  assert.deepEqual(fs.readFileSync(binary), before);
});

test('Go build refuses to skip the Android seccomp patch and pins the go.mod-compatible toolchain', () => {
  assert.match(builder, /NM="\$\{LLVM_NM:-\$\(command -v llvm-nm/);
  assert.match(builder, /llvm-nm is required/);
  assert.match(builder, /node \"\$PATCHER\" \"\$WORK\/go1\.26\.5\/bin\/go\" \"\$NM\" required/);
  assert.match(builder, /node \"\$PATCHER\" \"\$f\" \"\$NM\" optional/);
  assert.doesNotMatch(builder, /if \[ -n "\$NM" \]; then/);
  assert.match(goMod, /^go 1\.26\.5$/m);
  assert.match(builder, /GO_TARBALL_SHA256='[a-f0-9]{64}'/);
  assert.match(builder, /EXPECTED_BINARY_SHA256='1729db4afb39247c9d37010bba5df7398d183c092b4bd7d09036ba24f1ed9014'/);
  assert.match(gradle, /ndkVersion '27\.2\.12479018'/);
});
