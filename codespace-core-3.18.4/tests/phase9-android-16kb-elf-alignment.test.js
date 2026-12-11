'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const root = path.resolve(__dirname, '..', '..');
const gradle = fs.readFileSync(path.join(root, 'app/build.gradle'), 'utf8');
const cmake = fs.readFileSync(path.join(root, 'app/src/main/cpp/CMakeLists.txt'), 'utf8');
const termuxBuilder = fs.readFileSync(path.join(root, 'app/src/main/java/com/codespace/android/AndroidTermuxNativePtyBuilder.kt'), 'utf8');
const bashBuilder = fs.readFileSync(path.join(root, 'scripts/build-bash-android.sh'), 'utf8');

function walkFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? walkFiles(full) : [full];
  });
}

function inspectElf16k(file) {
  const data = fs.readFileSync(file);
  assert.equal(data.subarray(0, 4).toString('hex'), '7f454c46', `${file}: ELF magic`);
  assert.equal(data[4], 2, `${file}: ELF64 class`);
  assert.equal(data[5], 1, `${file}: little endian`);
  assert.equal(data.readUInt16LE(18), 183, `${file}: AArch64 machine`);
  const phoff = Number(data.readBigUInt64LE(32));
  const phentsize = data.readUInt16LE(54);
  const phnum = data.readUInt16LE(56);
  assert.ok(phoff >= 64 && phentsize >= 56 && phnum > 0, `${file}: valid program header table`);
  assert.ok(phoff + phentsize * phnum <= data.length, `${file}: program headers in bounds`);
  let loads = 0;
  let relro = null;
  const writableLoads = [];
  for (let index = 0; index < phnum; index++) {
    const offset = phoff + index * phentsize;
    const type = data.readUInt32LE(offset);
    if (type === 0x6474e552) {
      relro = {
        start: data.readBigUInt64LE(offset + 16),
        size: data.readBigUInt64LE(offset + 40)
      };
      continue;
    }
    if (type !== 1) continue;
    loads++;
    const flags = data.readUInt32LE(offset + 4);
    const pOffset = data.readBigUInt64LE(offset + 8);
    const pVaddr = data.readBigUInt64LE(offset + 16);
    const pFilesz = data.readBigUInt64LE(offset + 32);
    const pMemsz = data.readBigUInt64LE(offset + 40);
    const pAlign = data.readBigUInt64LE(offset + 48);
    assert.ok(pOffset + pFilesz <= BigInt(data.length), `${file}: PT_LOAD ${index} file range`);
    assert.ok(pAlign >= 16384n && (pAlign & (pAlign - 1n)) === 0n, `${file}: PT_LOAD ${index} p_align=${pAlign}`);
    assert.equal(pOffset % pAlign, pVaddr % pAlign, `${file}: PT_LOAD ${index} ELF p_align congruence`);
    if ((flags & 2) !== 0) writableLoads.push({ start: pVaddr, end: pVaddr + pMemsz });
  }
  assert.ok(loads > 0, `${file}: at least one PT_LOAD`);
  if (relro && relro.size > 0n) {
    const relroEnd = relro.start + relro.size;
    const writableTailSharesPage = writableLoads.some(segment => segment.start <= relro.start &&
      segment.end > relroEnd && relroEnd / 16384n === (segment.end - 1n) / 16384n);
    if (writableTailSharesPage && relroEnd % 16384n !== 0n) {
      throw new Error(`${file}: GNU_RELRO ends at 0x${relroEnd.toString(16)} before writable data in the same 16 KB page`);
    }
  }
  return loads;
}

test('checked-in Android native ELF binaries satisfy 16 KB PT_LOAD alignment', () => {
  const candidates = [
    ...walkFiles(path.join(root, 'app/src/main/jniLibs')).filter(file => file.endsWith('.so')),
    ...walkFiles(path.join(root, 'app/src/main/assets')).filter(file => file.endsWith('.so'))
  ];
  assert.ok(candidates.length >= 5, 'expected the checked-in JNI libraries and AntiGem bridge');
  for (const file of candidates) inspectElf16k(file);
});

test('RELRO validation rejects a writable tail sharing the final 16 KB page but accepts a full RELRO load', () => {
  const makeElf = relroSize => {
    const data = Buffer.alloc(64 + 56 * 2);
    data.write('\x7fELF', 0, 'binary');
    data[4] = 2;
    data[5] = 1;
    data.writeUInt16LE(3, 16);
    data.writeUInt16LE(183, 18);
    data.writeBigUInt64LE(64n, 32);
    data.writeUInt16LE(56, 54);
    data.writeUInt16LE(2, 56);
    const load = 64;
    data.writeUInt32LE(1, load);
    data.writeUInt32LE(6, load + 4);
    data.writeBigUInt64LE(0n, load + 8);
    data.writeBigUInt64LE(0n, load + 16);
    data.writeBigUInt64LE(BigInt(data.length), load + 32);
    data.writeBigUInt64LE(16384n, load + 40);
    data.writeBigUInt64LE(16384n, load + 48);
    const relro = 120;
    data.writeUInt32LE(0x6474e552, relro);
    data.writeBigUInt64LE(0n, relro + 16);
    data.writeBigUInt64LE(BigInt(relroSize), relro + 40);
    return data;
  };
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codespace-elf16k-'));
  const unsafe = path.join(directory, 'unsafe.so');
  const safe = path.join(directory, 'safe.so');
  try {
    fs.writeFileSync(unsafe, makeElf(4096));
    fs.writeFileSync(safe, makeElf(16384));
    assert.throws(() => inspectElf16k(unsafe), /GNU_RELRO/);
    assert.equal(inspectElf16k(safe), 1);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('Gradle rebuilds PTY with explicit 16 KB linker flags', () => {
  assert.match(gradle, /'-Wl,-z,max-page-size=16384',\s*'-Wl,-z,common-page-size=16384'/);
  assert.match(gradle, /androidElf16kAlignment\(binary\)\.ok/);
  assert.match(gradle, /androidElf16kAlignment\(ptyTermuxPtyLibrary\)\.ok/);
  assert.match(gradle, /programType == 0x6474e552L/);
  assert.match(gradle, /writableTailSharesPage/);
});

test('Termux PTY, Bash and CMake native builds all request 16 KB alignment', () => {
  assert.match(termuxBuilder, /-Wl,-z,max-page-size=16384 -Wl,-z,common-page-size=16384/);
  assert.match(bashBuilder, /-Wl,-z,max-page-size=16384 -Wl,-z,common-page-size=16384/);
  assert.match(cmake, /add_link_options\("-Wl,-z,max-page-size=16384" "-Wl,-z,common-page-size=16384"\)/);
});

test('Gradle keeps an explicit NDK revision and validates installed revision', () => {
  assert.match(gradle, /ndkVersion '27\.2\.12479018'/);
  assert.match(gradle, /def androidNdkVersion = '(?:27\.2\.12479018|29\.0\.14206865)'/);
  assert.match(gradle, /Pkg\.Revision/);
});

test('pre-build ELF gate covers generated PTY/Node libraries, Bash and packaged asset bridges', () => {
  const start = gradle.indexOf("tasks.register('verifyAndroidNativeElfAlignment')");
  assert.notEqual(start, -1);
  const end = gradle.indexOf("tasks.named('preBuild')", start);
  const task = gradle.slice(start, end);
  assert.match(task, /dependsOn\('prepareNodeMobileRuntime',\s*'buildNativePtyAndroid',\s*'prepareBashRuntime'\)/);
  assert.match(task, /ptyGeneratedJniRoot/);
  assert.match(task, /nodeMobileRoot/);
  assert.match(task, /bashRuntimeRoot/);
  assert.match(task, /src\/main\/assets/);
  assert.match(task, /requireAndroidElf16k\(binary\)/);
  assert.match(gradle.slice(end), /dependsOn\(tasks\.named\('prepareBashRuntime'\),\s*'verifyAndroidNativeElfAlignment'\)/);
  assert.match(gradle, /task\.dependsOn\('prepareNodeMobileRuntime',\s*'buildNativePtyAndroid',\s*'verifyAndroidNativeElfAlignment'\)/);
});
