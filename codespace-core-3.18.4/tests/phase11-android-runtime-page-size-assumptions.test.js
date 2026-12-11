'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const androidSourceRoot = path.join(root, 'app', 'src', 'main');
const SOURCE_EXTENSIONS = new Set(['.c', '.cc', '.cpp', '.h', '.hh', '.hpp', '.java', '.kt']);

function walkSourceFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const fullPath = path.join(directory, entry.name);
    return entry.isDirectory() ? walkSourceFiles(fullPath) :
      (SOURCE_EXTENSIONS.has(path.extname(entry.name)) ? [fullPath] : []);
  });
}

const MAPPING_APIS = /\b(?:mmap|munmap|mprotect|msync|mlock|munlock|madvise|memfd_create|ashmem_create_region|shm_open)\b|\bFileChannel\s*\.\s*map\s*\(|\bMappedByteBuffer\b/;
const RUNTIME_PAGE_SIZE_QUERY = /\bgetpagesize\s*\(|\bsysconf\s*\(\s*_SC_(?:PAGESIZE|PAGE_SIZE)\s*\)/;
const PAGE_SIZE_SYMBOLS = /\b(?:PAGE_SIZE|PAGE_MASK|PAGE_SHIFT)\b/;
const FIXED_PAGE_SIZE_CONTEXT = /(?:\b(?:4096|0x0*1000|4\s*\*\s*1024)\b[^\n]{0,80}\b(?:page(?:\s*size)?|mmap|mapping|align(?:ment)?)\b)|(?:\b(?:page(?:\s*size)?|mmap|mapping|align(?:ment)?)\b[^\n]{0,80}\b(?:4096|0x0*1000|4\s*\*\s*1024)\b)/i;
const FIXED_PAGE_MASK = /&\s*~\s*(?:0x0*fff|4095|\(?\s*(?:4096|0x1000)\s*-\s*1\s*\)?)|(?:0x0*fff|4095)\s*&|\b(?:page|addr|address|offset|start|end)\w*\s*(?:>>>?|<<|shr|shl)\s*12\b|\b1\s*(?:<<|shl)\s*12\b/i;

function readAndroidSources() {
  return walkSourceFiles(androidSourceRoot).map(file => ({
    file: path.relative(root, file).split(path.sep).join('/'),
    source: fs.readFileSync(file, 'utf8')
  }));
}

function pageSizeFindings(file, source) {
  const findings = [];
  const usesMappingApi = MAPPING_APIS.test(source);
  const hasRuntimePageSize = RUNTIME_PAGE_SIZE_QUERY.test(source);
  if (usesMappingApi && !hasRuntimePageSize) {
    findings.push(`${file}: virtual-memory mapping API without a runtime page-size query`);
  }
  if (PAGE_SIZE_SYMBOLS.test(source) && !hasRuntimePageSize) {
    findings.push(`${file}: page-size macro/symbol without a runtime page-size query`);
  }
  if (FIXED_PAGE_SIZE_CONTEXT.test(source) || FIXED_PAGE_MASK.test(source)) {
    findings.push(`${file}: possible hard-coded 4 KB page-size/alignment arithmetic`);
  }
  return findings;
}

test('Android-owned runtime sources do not map memory without querying the actual OS page size', () => {
  const findings = readAndroidSources().flatMap(({ file, source }) => pageSizeFindings(file, source)
    .filter(message => message.includes('mapping API') || message.includes('macro/symbol')));
  assert.deepEqual(findings, [], findings.join('\n'));
});

test('Android-owned runtime sources contain no fixed 4 KB page rounding or page masks', () => {
  const findings = readAndroidSources().flatMap(({ file, source }) => pageSizeFindings(file, source)
    .filter(message => message.includes('hard-coded 4 KB')));
  assert.deepEqual(findings, [], findings.join('\n'));
});

test('4 KB-sized buffers and input limits are not mistaken for OS page-size assumptions', () => {
  assert.deepEqual(pageSizeFindings('safe-buffer.cpp', 'char buffer[4096];'), []);
  assert.deepEqual(pageSizeFindings('safe-path.kt', 'private const val MAX_PATH_BYTES = 4096'), []);
  assert.deepEqual(pageSizeFindings('bad-page.cpp', 'auto page = address & ~0xfff;'), [
    'bad-page.cpp: possible hard-coded 4 KB page-size/alignment arithmetic'
  ]);
  assert.deepEqual(pageSizeFindings('bad-map.cpp', 'mmap(address, 4096, PROT_READ, flags, fd, offset);'), [
    'bad-map.cpp: virtual-memory mapping API without a runtime page-size query',
    'bad-map.cpp: possible hard-coded 4 KB page-size/alignment arithmetic'
  ]);
  assert.deepEqual(pageSizeFindings('dynamic-map.cpp', 'long page = sysconf(_SC_PAGESIZE); mmap(address, page, flags, fd, offset);'), []);
  assert.deepEqual(pageSizeFindings('wrong-sysconf.cpp', 'mmap(address, length, flags, fd, offset); long limit = sysconf(_SC_OPEN_MAX);'), [
    'wrong-sysconf.cpp: virtual-memory mapping API without a runtime page-size query'
  ]);
  assert.deepEqual(pageSizeFindings('bad-rounding.cpp', 'const auto pageStart = address & ~(4096 - 1);'), [
    'bad-rounding.cpp: possible hard-coded 4 KB page-size/alignment arithmetic'
  ]);
  assert.deepEqual(pageSizeFindings('bad-shift.cpp', 'const auto page = 1 << 12;'), [
    'bad-shift.cpp: possible hard-coded 4 KB page-size/alignment arithmetic'
  ]);
});
