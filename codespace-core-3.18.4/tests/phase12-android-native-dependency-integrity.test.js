'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');

const root = path.resolve(__dirname, '..', '..');
const gradle = fs.readFileSync(path.join(root, 'app/build.gradle'), 'utf8');
const rootGradle = fs.readFileSync(path.join(root, 'build.gradle'), 'utf8');
const cmake = fs.readFileSync(path.join(root, 'app/src/main/cpp/CMakeLists.txt'), 'utf8');
const termuxBuilder = fs.readFileSync(path.join(root, 'app/src/main/java/com/codespace/android/AndroidTermuxNativePtyBuilder.kt'), 'utf8');
const bashBuilder = fs.readFileSync(path.join(root, 'scripts/build-bash-android.sh'), 'utf8');
const goBuilder = fs.readFileSync(path.join(root, 'scripts/build-antigem-opencode-android.sh'), 'utf8');

function walkFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? walkFiles(full) : [full];
  });
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function cString(data, start, limit) {
  assert.ok(start >= 0 && start < limit && limit <= data.length, 'ELF dynamic string offset is in bounds');
  const end = data.indexOf(0, start);
  assert.ok(end >= start && end < limit, 'ELF dynamic string is terminated inside its table');
  return data.toString('utf8', start, end);
}

function inspectDynamicElf(file) {
  const data = fs.readFileSync(file);
  assert.equal(data.subarray(0, 4).toString('hex'), '7f454c46', `${file}: ELF magic`);
  assert.equal(data[4], 2, `${file}: ELF64`);
  assert.equal(data[5], 1, `${file}: little-endian`);
  const type = data.readUInt16LE(16);
  const machine = data.readUInt16LE(18);
  const shoff = Number(data.readBigUInt64LE(40));
  const shentsize = data.readUInt16LE(58);
  const shnum = data.readUInt16LE(60);
  assert.ok(shoff >= 64 && shentsize >= 64 && shnum > 0, `${file}: section table present`);
  assert.ok(shoff + shentsize * shnum <= data.length, `${file}: section table in bounds`);

  const sections = [];
  for (let i = 0; i < shnum; i++) {
    const off = shoff + i * shentsize;
    sections.push({
      type: data.readUInt32LE(off + 4),
      offset: Number(data.readBigUInt64LE(off + 24)),
      size: Number(data.readBigUInt64LE(off + 32)),
      link: data.readUInt32LE(off + 40),
      entsize: Number(data.readBigUInt64LE(off + 56))
    });
  }

  const needed = new Set();
  const runpaths = new Set();
  for (const section of sections) {
    if (section.type !== 6) continue; // SHT_DYNAMIC
    assert.ok(section.link < sections.length, `${file}: .dynamic links to .dynstr`);
    assert.ok(section.entsize >= 16 && section.offset + section.size <= data.length, `${file}: .dynamic bounds`);
    const strings = sections[section.link];
    assert.ok(strings.offset + strings.size <= data.length, `${file}: .dynstr bounds`);
    for (let off = section.offset; off + 16 <= section.offset + section.size; off += section.entsize) {
      const tag = data.readBigInt64LE(off);
      const value = data.readBigUInt64LE(off + 8);
      if (tag === 0n) break; // DT_NULL
      if (tag !== 1n && tag !== 15n && tag !== 29n) continue; // NEEDED, RPATH, RUNPATH
      const index = Number(value);
      if (index === 0 || index >= strings.size) continue;
      const entry = cString(data, strings.offset + index, strings.offset + strings.size);
      if (tag === 1n) needed.add(entry);
      else runpaths.add(entry);
    }
  }

  const phoff = Number(data.readBigUInt64LE(32));
  const phentsize = data.readUInt16LE(54);
  const phnum = data.readUInt16LE(56);
  assert.ok(phoff >= 64 && phentsize >= 56 && phnum > 0 && phoff + phentsize * phnum <= data.length,
    `${file}: program header table valid`);
  let interpreter = null;
  for (let i = 0; i < phnum; i++) {
    const off = phoff + i * phentsize;
    if (data.readUInt32LE(off) !== 3) continue; // PT_INTERP
    const stringOffset = Number(data.readBigUInt64LE(off + 8));
    const stringSize = Number(data.readBigUInt64LE(off + 32));
    assert.ok(stringOffset + stringSize <= data.length && stringSize > 0, `${file}: PT_INTERP bounds`);
    interpreter = data.toString('utf8', stringOffset, stringOffset + stringSize).replace(/\0+$/, '');
  }
  return { type, machine, needed: [...needed].sort(), runpaths: [...runpaths].sort(), interpreter };
}

function assertRelocatableRunpaths(runpaths, label) {
  for (const pathValue of runpaths) {
    for (const item of pathValue.split(':')) {
      assert.ok(item === '$ORIGIN' || item.startsWith('$ORIGIN/'),
        `${label}: absolute or non-relocatable RPATH/RUNPATH rejected: ${pathValue}`);
    }
  }
}

function inspectProgramHeaderDynamic(file) {
  const data = fs.readFileSync(file);
  assert.equal(data.subarray(0, 6).toString('hex'), '7f454c460201', `${file}: ELF64 little endian`);
  const phoff = Number(data.readBigUInt64LE(32));
  const phentsize = data.readUInt16LE(54);
  const phnum = data.readUInt16LE(56);
  assert.ok(phoff >= 64 && phentsize >= 56 && phnum > 0 && phoff + phentsize * phnum <= data.length);
  const loads = [];
  let dynamic = null;
  for (let i = 0; i < phnum; i++) {
    const off = phoff + i * phentsize;
    const kind = data.readUInt32LE(off);
    const fileOffset = Number(data.readBigUInt64LE(off + 8));
    const address = Number(data.readBigUInt64LE(off + 16));
    const size = Number(data.readBigUInt64LE(off + 32));
    assert.ok(fileOffset + size <= data.length);
    if (kind === 1) loads.push({ fileOffset, address, size });
    if (kind === 2) {
      assert.equal(dynamic, null, 'only one PT_DYNAMIC is expected');
      dynamic = { fileOffset, size };
    }
  }
  const neededOffsets = [];
  const pathOffsets = [];
  let stringAddress = -1;
  let stringSize = -1;
  if (dynamic) {
    assert.ok(dynamic.size >= 16 && dynamic.size % 16 === 0);
    let terminated = false;
    for (let off = dynamic.fileOffset; off + 16 <= dynamic.fileOffset + dynamic.size; off += 16) {
      const tag = data.readBigInt64LE(off);
      const value = Number(data.readBigUInt64LE(off + 8));
      if (tag === 0n) { terminated = true; break; }
      if (tag === 1n) neededOffsets.push(value);
      else if (tag === 5n) stringAddress = value;
      else if (tag === 10n) stringSize = value;
      else if (tag === 15n || tag === 29n) pathOffsets.push(value);
    }
    assert.ok(terminated, 'PT_DYNAMIC contains DT_NULL');
  }
  if (neededOffsets.length || pathOffsets.length) {
    assert.ok(stringAddress >= 0 && stringSize > 0, 'DT_STRTAB and DT_STRSZ exist');
    const mapped = loads.find(load => stringAddress >= load.address &&
      stringAddress - load.address <= load.size && stringSize <= load.size - (stringAddress - load.address));
    assert.ok(mapped, 'DT_STRTAB maps into a file-backed PT_LOAD');
    const base = mapped.fileOffset + stringAddress - mapped.address;
    const readString = index => {
      assert.ok(index >= 0 && index < stringSize);
      const start = base + index;
      const end = data.indexOf(0, start);
      assert.ok(end >= start && end < base + stringSize);
      return data.toString('utf8', start, end);
    };
    return { needed: neededOffsets.map(readString).sort(), runpaths: pathOffsets.map(readString).sort() };
  }
  return { needed: [], runpaths: [] };
}

const artifacts = [
  {
    relative: 'app/src/main/jniLibs/arm64-v8a/libc++_shared.so',
    sha256: 'f9992c4ba6b7c5a716e3a202fceb1ce029d6a2b0605838ac6b3219f489dd7970',
    needed: ['libc.so', 'libdl.so', 'libm.so'], runpaths: [], interpreter: null
  },
  {
    relative: 'app/src/main/jniLibs/arm64-v8a/libcodespace-node-runner.so',
    sha256: '63959a463c7e9336a7c2569de0a5e7437f4932e610015af370c3c4c7f6eba633',
    needed: ['libandroid.so', 'libc++_shared.so', 'libc.so', 'libdl.so', 'liblog.so', 'libnode.so'],
    runpaths: ['$ORIGIN'], interpreter: '/system/bin/linker64'
  },
  {
    relative: 'app/src/main/jniLibs/arm64-v8a/libcodespace_node.so',
    sha256: '6afdac1081aeb18df030092a1fa23218f49807f805ea5f1fb9036dcbb463118c',
    needed: ['libandroid.so', 'libc++_shared.so', 'libc.so', 'libdl.so', 'liblog.so', 'libnode.so'].sort(),
    runpaths: ['$ORIGIN'], interpreter: null
  },
  {
    relative: 'app/src/main/jniLibs/arm64-v8a/libcodespace_pty.so',
    sha256: 'e47d8cc780f4d36a2fc10ccc93e04299fd748a1ba9dbb9c93c2c468641a6f7b8',
    needed: ['libandroid.so', 'libc++_shared.so', 'libc.so', 'libdl.so', 'liblog.so'],
    runpaths: ['$ORIGIN'], interpreter: null,
    legacyOnly: true
  },
  {
    relative: 'app/src/main/assets/antigem-opencode/libcodespace_opencode_bridge.so',
    sha256: '1729db4afb39247c9d37010bba5df7398d183c092b4bd7d09036ba24f1ed9014',
    needed: [], runpaths: [], interpreter: '/system/bin/linker64'
  }
];

test('checked-in Android native artifacts match the reviewed SHA-256 and ELF identity manifest', () => {
  for (const artifact of artifacts) {
    const file = path.join(root, artifact.relative);
    assert.ok(fs.statSync(file).isFile(), `${artifact.relative}: present`);
    assert.equal(sha256(file), artifact.sha256, `${artifact.relative}: pinned SHA-256`);
    const info = inspectDynamicElf(file);
    assert.equal(info.type, 3, `${artifact.relative}: ET_DYN`);
    assert.equal(info.machine, 183, `${artifact.relative}: AArch64`);
    assert.deepEqual(info.needed, artifact.needed, `${artifact.relative}: DT_NEEDED inventory`);
    assert.deepEqual(info.runpaths, artifact.runpaths, `${artifact.relative}: RPATH/RUNPATH inventory`);
    assert.equal(info.interpreter, artifact.interpreter, `${artifact.relative}: PT_INTERP`);
    assertRelocatableRunpaths(info.runpaths, artifact.relative);
  }
});

test('legacy PTY fallback is not accepted as the active interactive PTY when it needs libc++_shared', () => {
  const legacy = artifacts.find(item => item.legacyOnly);
  assert.ok(legacy, 'legacy PTY artifact is explicitly classified');
  assert.ok(legacy.needed.includes('libc++_shared.so'));
  assert.match(gradle, /!info\.neededLibraries\.contains\('libc\+\+_shared\.so'\)/);
  assert.match(gradle, /interactive PTY remains unavailable/);
});

test('only one checked-in libc++ shared runtime is provided for the ARM64 app ABI', () => {
  const providers = walkFiles(path.join(root, 'app/src/main')).filter(file => path.basename(file) === 'libc++_shared.so');
  assert.equal(providers.length, 1, `single checked-in libc++ provider expected, found: ${providers.join(', ')}`);
  assert.ok(fs.statSync(providers[0]).size > 0, 'the selected libc++ provider is non-empty');
});

test('Node Mobile runtime remains pinned to the current Node 24 LTS mobile release and archive digest', () => {
  assert.match(gradle, /def nodeMobileVersion = '24\.22\.1-0'/);
  assert.match(gradle, /def nodeMobileArchiveSha256 = 'd6fd9f610fe5d81fede8f0d400c5a62723247725a19831835f15abf4f0604250'/);
  assert.match(gradle, /if \(sha256\(tmp\) != nodeMobileArchiveSha256\)/);
  assert.match(gradle, /new File\(nodeMobileRoot, '\.verified'\)\.text\.trim\(\) == nodeMobileArchiveSha256/);
  assert.match(gradle, /abiFilters 'arm64-v8a'/);
});

test('AntiGem Go bridge has a pinned upstream commit, toolchain archive and byte-for-byte output digest', () => {
  const asset = path.join(root, 'app/src/main/assets/antigem-opencode/libcodespace_opencode_bridge.so');
  const actual = sha256(asset);
  const expected = goBuilder.match(/EXPECTED_BINARY_SHA256='([a-f0-9]{64})'/)?.[1];
  assert.ok(expected, 'expected bridge output SHA-256 is pinned');
  assert.equal(actual, expected, 'checked-in bridge equals the reproducible build output hash');
  assert.match(goBuilder, /UPSTREAM_COMMIT='[a-f0-9]{40}'/);
  assert.match(goBuilder, /UPSTREAM_TARBALL_SHA256='[a-f0-9]{64}'/);
  assert.match(goBuilder, /GO_TARBALL_SHA256='[a-f0-9]{64}'/);
  assert.match(goBuilder, /go1\.26\.5\.linux-arm64\.tar\.gz/);
});

test('Bash source download uses the reviewed SHA-256 instead of MD5', () => {
  assert.match(bashBuilder, /^VERSION=5\.2\.37$/m);
  assert.match(bashBuilder, /^SHA256=9599b22ecd1d5787ad7d3b7bf0c59f312b3396d1e281175dd1f8a4014da621ff$/m);
  assert.match(bashBuilder, /sha256_file "\$ARCHIVE"/);
  assert.match(bashBuilder, /sha256_file "\$ARCHIVE\.part"/);
  assert.doesNotMatch(bashBuilder, /\bMD5\b|md5sum|md5_file/);
});

test('Chaquopy and Python are explicitly versioned; native rebuild paths avoid host absolute RUNPATHs', () => {
  assert.match(rootGradle, /id 'com\.chaquo\.python' version '17\.2\.0'/);
  assert.match(gradle, /version = '3\.13'/);
  assert.match(cmake, /CMAKE_BUILD_WITH_INSTALL_RPATH TRUE/);
  assert.match(cmake, /CMAKE_INSTALL_RPATH_USE_LINK_PATH FALSE/);
  assert.match(cmake, /INSTALL_RPATH "\$ORIGIN"/);
  assert.match(gradle, /'-Wl,-rpath,\$ORIGIN'/);
  assert.ok(termuxBuilder.includes("-Wl,-rpath,'${'$'}ORIGIN'"));
  assert.match(termuxBuilder, /non-relocatable RUNPATH/);
  assert.match(gradle, /androidElfRunpathRelocatable\(binary\)/);
  assert.match(gradle, /Final APK contains a native ELF with an absolute\/non-relocatable RPATH\/RUNPATH/);
});

test('RUNPATH policy accepts origin-relative entries and rejects build-host absolute paths', () => {
  assertRelocatableRunpaths([], 'no RUNPATH');
  assertRelocatableRunpaths(['$ORIGIN'], 'sibling library RUNPATH');
  assertRelocatableRunpaths(['$ORIGIN/lib'], 'relative library subdirectory');
  assert.throws(() => assertRelocatableRunpaths(['/data/data/com.example/ndk/sysroot/usr/lib:$ORIGIN'], 'fixture'), /non-relocatable/);
  assert.throws(() => assertRelocatableRunpaths(['$ORIGIN:/system/lib64'], 'fixture'), /non-relocatable/);
});

test('final APK gate enforces one runtime provider, ARM64-only packaging and dependency closure', () => {
  const start = gradle.indexOf('def verifyPackagedAndroidApk =');
  const end = gradle.indexOf("tasks.named('preBuild')", start);
  assert.ok(start >= 0 && end > start, 'final APK verifier is present');
  const verifier = gradle.slice(start, end);
  assert.match(verifier, /packagedLibcxxCount != 1/);
  assert.match(verifier, /packagedNodeCount != 1/);
  assert.match(verifier, /parts\[1\] != 'arm64-v8a'/);
  assert.match(verifier, /firstPartyNeededLibraries\.each/);
  assert.match(verifier, /'libnode\.so', 'libc\+\+_shared\.so'/);
  assert.match(verifier, /Final APK native dependency closure is incomplete/);
  assert.match(verifier, /androidElfRunpathRelocatable\(extracted\)/);
  assert.match(verifier, /requireAndroidElf16k\(extracted\)/);
  assert.match(gradle, /task\.name\.startsWith\('package'\)/);
});

test('PT_DYNAMIC parser keeps dependency and RUNPATH checks working after section headers are stripped', () => {
  for (const artifact of artifacts) {
    const file = path.join(root, artifact.relative);
    const parsed = inspectProgramHeaderDynamic(file);
    const sections = inspectDynamicElf(file);
    assert.deepEqual(parsed.needed, sections.needed, `${artifact.relative}: PT_DYNAMIC dependencies`);
    assert.deepEqual(parsed.runpaths, sections.runpaths, `${artifact.relative}: PT_DYNAMIC RUNPATH`);
  }
  const source = path.join(root, artifacts[2].relative);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codespace-elf-no-shdr-'));
  const sectionless = path.join(tempDir, 'sectionless.so');
  try {
    const bytes = fs.readFileSync(source);
    bytes.writeBigUInt64LE(0n, 40); // e_shoff
    bytes.writeUInt16LE(0, 58); // e_shentsize
    bytes.writeUInt16LE(0, 60); // e_shnum
    bytes.writeUInt16LE(0, 62); // e_shstrndx
    fs.writeFileSync(sectionless, bytes);
    assert.deepEqual(inspectProgramHeaderDynamic(sectionless), {
      needed: ['libandroid.so', 'libc++_shared.so', 'libc.so', 'libdl.so', 'liblog.so', 'libnode.so'],
      runpaths: ['$ORIGIN']
    });
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
  assert.match(gradle, /def androidElfDynamicInfo =/);
  assert.match(gradle, /kind == 2L/);
  assert.match(gradle, /tag == 5L/);
  assert.match(gradle, /tag == 10L/);
  assert.match(gradle, /Native ELF dynamic metadata could not be parsed/);
  assert.match(gradle, /Final APK native ELF dynamic metadata could not be parsed/);
});
