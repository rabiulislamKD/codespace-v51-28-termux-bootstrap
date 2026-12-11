'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '../..');
const native = fs.readFileSync(path.join(root, 'app/src/main/java/com/codespace/android/AndroidLocalHttpApi.kt'), 'utf8');
const tools = fs.readFileSync(path.join(root, 'codespace-core-3.18.4/src-js/08-tools.js'), 'utf8');

const block = (source, start, end) => {
  const a = source.indexOf(start);
  assert.notEqual(a, -1, `missing start marker: ${start}`);
  const b = source.indexOf(end, a + start.length);
  assert.notEqual(b, -1, `missing end marker: ${end}`);
  return source.slice(a, b);
};

test('phase28: saved API credentials are encrypted with Android Keystore AES-GCM', () => {
  assert.match(native, /KeyStore\.getInstance\("AndroidKeyStore"\)/);
  assert.match(native, /KeyGenParameterSpec\.Builder\(/);
  assert.match(native, /KeyProperties\.BLOCK_MODE_GCM/);
  assert.match(native, /Cipher\.getInstance\("AES\/GCM\/NoPadding"\)/);
  assert.match(native, /COLLECTION_KEY_ALIAS = "codespace_api_collection_v1"/);
  assert.match(native, /COLLECTION_ENVELOPE_FORMAT = "codespace-api-collection-aesgcm-v1"/);
  assert.match(native, /cipher\.updateAAD\(COLLECTION_AAD\)/);
  assert.match(native, /Base64\.encodeToString\(encrypted, Base64\.NO_WRAP\)/);
  assert.match(native, /getCollectionKey\(createIfMissing = false\)/);
  assert.match(native, /encrypted requests were preserved and cannot be overwritten/);
});

test('phase28: encrypted collection payload is authenticated and size-bounded before parsing', () => {
  const load = block(native, 'private fun loadCollection()', 'private fun writeCollection(');
  assert.match(load, /MAX_COLLECTION_FILE_BYTES/);
  assert.match(load, /iv\.size == GCM_IV_BYTES/);
  assert.match(load, /GCM_TAG_BYTES \/ 8/);
  assert.match(load, /cipher\.doFinal\(ciphertext\)/);
  assert.match(load, /plaintext\.size <= MAX_COLLECTION_BYTES/);
  assert.match(load, /Decrypted API collection is malformed/);
});

test('phase28: Phase 27 plaintext collections migrate atomically and never silently discard credentials', () => {
  const load = block(native, 'private fun loadCollection()', 'private fun writeCollection(');
  assert.match(load, /One-time migration for Phase 27 plaintext collections/);
  assert.match(load, /writeCollection\(parsed\)/);
  assert.match(load, /Saved API collection is malformed/);
  const write = block(native, 'private fun writeCollection(', 'private fun getCollectionKey(');
  assert.match(write, /collectionAtomic\.startWrite\(\)/);
  assert.match(write, /stream\.fd\.sync\(\)/);
  assert.match(write, /collectionAtomic\.finishWrite\(stream\)/);
  assert.match(write, /collectionAtomic\.failWrite\(stream\)/);
});

test('phase28: response history has both item and aggregate byte limits', () => {
  assert.match(native, /MAX_RECENT_RESPONSES = 10/);
  assert.match(native, /MAX_RECENT_RESPONSE_BYTES = 2_000_000L/);
  assert.match(native, /recentResponses\.sumOf \{ it\.size\.toLong\(\) \} > MAX_RECENT_RESPONSE_BYTES/);
  assert.match(native, /recentResponses\.removeAt\(recentResponses\.lastIndex\)/);
});

test('phase28: sensitive response headers are redacted before direct tool output and history', () => {
  assert.match(native, /finalHeaders = redactResponseHeaders\(headerMap\)/);
  assert.match(native, /SENSITIVE_RESPONSE_HEADER\.containsMatchIn\(key\)/);
  assert.match(native, /sanitized\.put\(key, "\*\*\*"\)/);
});

test('phase28: request headers reject control characters beyond legal horizontal tab', () => {
  assert.match(native, /value\.none \{ \(it\.code < 0x20 && it != '\\t'\) \|\| it\.code == 0x7f \}/);
});

test('phase28: API tool continues to disclose memory-only response history lifecycle', () => {
  assert.match(tools, /at most 10 recent responses with a 2 MB aggregate body budget in memory/);
  assert.match(tools, /2 MB aggregate body budget in memory/);
  assert.match(tools, /history is memory-only/);
  assert.match(tools, /Android Keystore AES-GCM key/);
});
