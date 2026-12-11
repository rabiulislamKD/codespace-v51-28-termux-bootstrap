#!/usr/bin/env node
'use strict';

// Patch the one known Go ARM64 syscall.Faccessat branch that selects
// faccessat2(AT_EACCESS) on Android. This is deliberately fail-closed: a
// matching symbol with an unexpected instruction is a toolchain change that
// must be reviewed, not silently shipped.
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const [binaryPath, nmPath, mode = 'optional'] = process.argv.slice(2);
if (!binaryPath || !nmPath || !['required', 'optional'].includes(mode)) {
  fail('Usage: patch-go-faccessat2.js <ARM64-Go-tool> <llvm-nm> [required|optional]');
}

let symbols;
try {
  symbols = execFileSync(nmPath, ['-n', binaryPath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
} catch (error) {
  fail(`Unable to inspect Go tool symbols with ${nmPath}: ${error.message}`);
}
const matches = [...symbols.matchAll(/^\s*([0-9a-fA-F]+)\s+[A-Za-z?]\s+syscall\.Faccessat\s*$/gm)];
if (matches.length === 0) {
  if (mode === 'required') fail(`${binaryPath}: required syscall.Faccessat symbol is missing`);
  process.stdout.write(`${binaryPath}: syscall.Faccessat not present; no patch needed\n`);
  process.exit(0);
}
if (matches.length !== 1) fail(`${binaryPath}: expected one syscall.Faccessat symbol, found ${matches.length}`);

const data = fs.readFileSync(binaryPath);
if (data.length < 64 || data.subarray(0, 6).toString('hex') !== '7f454c460201' ||
    data.readUInt16LE(18) !== 183) fail(`${binaryPath}: expected ELF64 little-endian AArch64 Go tool`);
const phoff = Number(data.readBigUInt64LE(32));
const phentsize = data.readUInt16LE(54);
const phnum = data.readUInt16LE(56);
if (phentsize < 56 || phnum < 1 || phoff + phentsize * phnum > data.length) {
  fail(`${binaryPath}: invalid ELF program-header table`);
}

const symbolAddress = BigInt(`0x${matches[0][1]}`);
// Go 1.26's syscall.Faccessat ARM64 body places the faccessat2-selection
// instruction at +0x20 from the function entry. The opcode is checked below.
const patchAddress = symbolAddress + 0x20n;
let patchOffset = -1;
for (let i = 0; i < phnum; i++) {
  const off = phoff + i * phentsize;
  if (data.readUInt32LE(off) !== 1) continue; // PT_LOAD
  const flags = data.readUInt32LE(off + 4);
  const fileOffset = data.readBigUInt64LE(off + 8);
  const virtualAddress = data.readBigUInt64LE(off + 16);
  const fileSize = data.readBigUInt64LE(off + 32);
  const memorySize = data.readBigUInt64LE(off + 40);
  if (fileSize > memorySize || fileOffset + fileSize > BigInt(data.length) ||
      virtualAddress + fileSize > 0xffffffffffffffffn) {
    fail(`${binaryPath}: invalid PT_LOAD file/memory bounds`);
  }
  if ((flags & 1) === 0 || patchAddress < virtualAddress || patchAddress - virtualAddress + 4n > fileSize) continue;
  const candidate = fileOffset + patchAddress - virtualAddress;
  if (candidate + 4n > BigInt(data.length)) fail(`${binaryPath}: patch instruction maps outside the file`);
  if (patchOffset !== -1) fail(`${binaryPath}: patch instruction maps to overlapping PT_LOAD segments`);
  patchOffset = Number(candidate);
}
if (patchOffset < 0) fail(`${binaryPath}: syscall.Faccessat patch address is not file-backed by PT_LOAD`);

const current = data.subarray(patchOffset, patchOffset + 4).toString('hex');
if (current === 'b1000014') {
  process.stdout.write(`${binaryPath}: faccessat2 branch already patched\n`);
  process.exit(0);
}
if (current !== '241600b4') {
  fail(`${binaryPath}: unexpected syscall.Faccessat opcode ${current}; refusing unsafe patch`);
}
data.writeUInt32LE(0x140000b1, patchOffset); // cbz x4 -> branch to legacy faccessat path
fs.writeFileSync(binaryPath, data);
process.stdout.write(`${binaryPath}: patched syscall.Faccessat faccessat2 branch\n`);
