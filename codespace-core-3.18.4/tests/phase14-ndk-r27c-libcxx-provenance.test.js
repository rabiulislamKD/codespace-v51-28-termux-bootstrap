'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..', '..');
const gradle = fs.readFileSync(path.join(root, 'app/build.gradle'), 'utf8');
const goBuilder = fs.readFileSync(path.join(root, 'scripts/build-antigem-opencode-android.sh'), 'utf8');
const bashBuilder = fs.readFileSync(path.join(root, 'scripts/build-bash-android.sh'), 'utf8');
const phase13Report = fs.readFileSync(path.join(root, 'CODESPACE-V51.28-FORENSIC-AUDIT-PHASE13.md'), 'utf8');
const manifest = fs.readFileSync(path.join(root, 'ANDROID-NATIVE-DEPENDENCY-MANIFEST-PHASE12.md'), 'utf8');

function readAndroidIdentNotes(file) {
  const data = fs.readFileSync(file);
  assert.equal(data.subarray(0, 6).toString('hex'), '7f454c460201', 'ELF64 little-endian');
  const phoff = Number(data.readBigUInt64LE(32));
  const phentsize = data.readUInt16LE(54);
  const phnum = data.readUInt16LE(56);
  assert.ok(phoff >= 64 && phentsize >= 56 && phnum > 0 && phoff + phentsize * phnum <= data.length,
    'program header table is valid');
  const notes = [];
  for (let i = 0; i < phnum; i++) {
    const off = phoff + i * phentsize;
    if (data.readUInt32LE(off) !== 4) continue; // PT_NOTE
    const start = Number(data.readBigUInt64LE(off + 8));
    const size = Number(data.readBigUInt64LE(off + 32));
    assert.ok(start + size <= data.length, 'PT_NOTE is file-backed');
    let cursor = start;
    const end = start + size;
    while (cursor + 12 <= end) {
      const namesz = data.readUInt32LE(cursor);
      const descsz = data.readUInt32LE(cursor + 4);
      const type = data.readUInt32LE(cursor + 8);
      cursor += 12;
      const nameStart = cursor;
      const nameEnd = nameStart + namesz;
      assert.ok(nameEnd <= end, 'note owner is in bounds');
      const name = data.toString('utf8', nameStart, nameEnd).replace(/\0+$/, '');
      cursor = nameStart + ((namesz + 3) & ~3);
      const descStart = cursor;
      const descEnd = descStart + descsz;
      assert.ok(descEnd <= end, 'note description is in bounds');
      const desc = data.subarray(descStart, descEnd);
      if (name === 'Android' && type === 1) {
        const strings = [...desc.toString('latin1').matchAll(/[\x20-\x7e]{4,}/g)].map(m => m[0]);
        notes.push({ descsz, strings });
      }
      cursor = descStart + ((descsz + 3) & ~3);
    }
  }
  return notes;
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

test('checked-in libc++ Android ident is the known r27-beta1 / 11883388 fingerprint', () => {
  const file = path.join(root, 'app/src/main/jniLibs/arm64-v8a/libc++_shared.so');
  const notes = readAndroidIdentNotes(file);
  assert.equal(notes.length, 1, 'one Android NT_VERSION note');
  assert.equal(notes[0].descsz, 0x84, 'reviewed Android ident descriptor size');
  assert.ok(notes[0].strings.includes('r27-beta1'), 'runtime reports r27-beta1 note');
  assert.ok(notes[0].strings.includes('11883388'), 'runtime reports build ID 11883388');
  assert.equal(sha256(file), 'f9992c4ba6b7c5a716e3a202fceb1ce029d6a2b0605838ac6b3219f489dd7970',
    'reviewed runtime bytes remain pinned');
});

test('NDK r27c runtime note is documented as an upstream-reported packaging anomaly, not proof of ABI failure', () => {
  assert.match(gradle, /ndkVersion '27\.2\.12479018'/);
  assert.match(phase13Report, /upstream-reported r27c packaging anomaly/);
  assert.match(phase13Report, /exact archive-byte identity was not established/);
  assert.match(manifest, /r27-beta1.*11883388/);
  assert.doesNotMatch(phase13Report, /This is a provenance mismatch, not a demonstrated ABI defect/);
});

test('Go toolchain upgrade remains blocked by the exact bridge digest and guarded syscall patch contract', () => {
  assert.match(goBuilder, /go1\.26\.5\.linux-arm64\.tar\.gz/);
  assert.match(goBuilder, /GO_TARBALL_SHA256='[a-f0-9]{64}'/);
  assert.match(goBuilder, /EXPECTED_BINARY_SHA256='1729db4afb39247c9d37010bba5df7398d183c092b4bd7d09036ba24f1ed9014'/);
  assert.match(goBuilder, /node "\$PATCHER" "\$WORK\/go1\.26\.5\/bin\/go" "\$NM" required/);
});

test('Bash 5.2.37 remains pinned until a patched 5.3 Android build and runtime suite exist', () => {
  assert.match(bashBuilder, /^VERSION=5\.2\.37$/m);
  assert.match(bashBuilder, /^SHA256=[a-f0-9]{64}$/m);
  assert.match(bashBuilder, /-Wl,-z,max-page-size=16384/);
});
