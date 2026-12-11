'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '../..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const guard = read('app/src/main/java/com/codespace/android/AndroidNetworkGuard.kt');
const http = read('app/src/main/java/com/codespace/android/AndroidLocalHttpApi.kt');
const bridge = read('codespace-core-3.18.4/src-js/09-browser-bridge.js');

function block(source, start, end) {
  const a = source.indexOf(start);
  assert.notEqual(a, -1, `missing start marker: ${start}`);
  const b = source.indexOf(end, a + start.length);
  assert.notEqual(b, -1, `missing end marker: ${end}`);
  return source.slice(a, b);
}

test('phase29: Android network guard allows only global-unicast IPv6 and rejects NAT64, 6to4 and special-use ranges', () => {
  assert.match(guard, /\(bytes\[0\] and 0xe0\) != 0x20/);
  assert.match(guard, /bytes\[0\] == 0x20 && bytes\[1\] == 0x01 && \(bytes\[2\] and 0xfe\) == 0x00/);
  assert.match(guard, /bytes\[0\] == 0x20 && bytes\[1\] == 0x02/);
  assert.match(guard, /bytes\[0\] == 0x20 && bytes\[1\] == 0x01 && bytes\[2\] == 0x0d && bytes\[3\] == 0xb8/);
  assert.match(guard, /bytes\[0\] == 0x3f && bytes\[1\] == 0xff/);
  assert.match(guard, /IPv4-mapped IPv6 addresses must pass the IPv4 public-address check/);
});

test('phase29: mutating API approval preview hides query values, header values and body content', () => {
  const request = block(bridge, "case 'http_request': case 'api_test': {", "    case 'api_collection': {");
  assert.match(request, /\?\[query values hidden\]/);
  assert.match(request, /Object\.keys\(a\.headers\)/);
  assert.match(request, /contents hidden for privacy/);
  assert.doesNotMatch(request, /JSON\.stringify\(a\.body, null, 1\)/);
  assert.doesNotMatch(request, /JSON\.stringify\(a\.form\)\.slice/);
});

test('phase29: Android URL redaction handles URL-decoded auth/session/legacy secret parameter names', () => {
  assert.match(http, /URLDecoder\.decode\(encodedName, "UTF-8"\)/);
  assert.match(http, /SENSITIVE_QUERY_PARAMETER\.containsMatchIn\(decodedName\)/);
  assert.match(http, /passw\|pwd\|api\[-_\]\?key/);
  assert.match(http, /session\|\^sid\$\|jwt\|credential\|bearer\|oauth/);
});

test('phase29: JSON inspection accepts JSON scalars and rejects valid-prefix-plus-trailing-garbage', () => {
  const parser = block(http, 'private fun parseJson(', 'private fun jsonPath(');
  assert.match(parser, /val value = tokener\.nextValue\(\)/);
  assert.match(parser, /tokener\.nextClean\(\) == 0\.toChar\(\)/);
  assert.doesNotMatch(parser, /startsWith\("\{"\).*startsWith\("\["\)/s);
});

test('phase29: collection run requires every supplied selector to match the same saved request', () => {
  const collection = block(http, 'fun collection(body: JSONObject)', 'fun inspect(body: JSONObject)');
  assert.match(collection, /\(id\.isBlank\(\) \|\| it\.optString\("id"\) == id\) && \(name\.isBlank\(\) \|\| it\.optString\("name"\) == name\)/);
});

test('phase29: collection URLs are rejected rather than silently truncated on save', () => {
  const collection = block(http, 'fun collection(body: JSONObject)', 'fun inspect(body: JSONObject)');
  assert.match(http, /MAX_COLLECTION_URL_CHARS = 2000/);
  assert.match(collection, /require\(url\.length <= MAX_COLLECTION_URL_CHARS\)/);
  assert.doesNotMatch(collection, /optString\("url", ""\)\.take\(2000\)/);
});


test('phase29: collection delete does not OR-match two different records when id and name conflict', () => {
  const collection = block(http, '"delete" -> {', '                else -> throw IllegalArgumentException("Unknown action');
  assert.match(collection, /\(id\.isBlank\(\) \|\| item\.optString\("id"\) == id\) && \(name\.isBlank\(\) \|\| item\.optString\("name"\) == name\)/);
});

test('phase29: collection save rejects conflicting id/name targets and preserves the matched item identity', () => {
  const collection = block(http, '"save" -> {', '                    if (next.length() > MAX_COLLECTION_ITEMS)');
  assert.match(collection, /existingById == null \|\| existingByName == null \|\| existingById\.optString\("id"\) == existingByName\.optString\("id"\)/);
  assert.match(collection, /val replacementId = existingById\?\.optString\("id"\) \?: existingByName\?\.optString\("id"\)/);
  assert.match(collection, /existingByName\?\.optString\("id"\)\.orEmpty\(\)\.ifBlank/);
  assert.match(collection, /existing\.optString\("id"\) == replacementId/);
});

test('phase29: unsupported or duplicate request headers fail instead of being silently dropped', () => {
  const validation = block(http, 'private fun validateHeaders(', 'private fun encodeBody(');
  assert.match(validation, /normalized !in FORBIDDEN_REQUEST_HEADERS/);
  assert.match(validation, /seen\.add\(normalized\)/);
  assert.match(http, /FORBIDDEN_REQUEST_HEADERS = setOf\("host", "connection", "content-length"/);
});

test('phase29: sensitive session/JWT/auth response headers are redacted', () => {
  assert.match(http, /SENSITIVE_RESPONSE_HEADER = Regex\(.*authentication-info.*secret.*session.*jwt.*bearer/s);
});


test('phase29: query and form limits reject overflow instead of silently dropping fields or truncating values', () => {
  const query = block(http, 'private fun appendQuery(', 'private fun parseJson(');
  const form = block(http, 'private fun encodeBody(', 'private fun appendQuery(');
  assert.match(query, /require\(query\.length\(\) <= MAX_QUERY_PARAMETERS\)/);
  assert.match(query, /require\(value\.length <= MAX_QUERY_VALUE_CHARS\)/);
  assert.doesNotMatch(query, /take\(40\)|take\(100\)|take\(2000\)/);
  assert.match(form, /require\(form\.length\(\) <= MAX_QUERY_PARAMETERS\)/);
  assert.match(form, /value\.length <= MAX_FORM_VALUE_CHARS/);
  assert.doesNotMatch(form, /take\(40\)|take\(100\)|take\(10_000\)/);
});


test('phase29: a response exactly at the 2 MB cap is not automatically marked truncated', () => {
  assert.doesNotMatch(http, /output\.size\(\) >= cap/);
  assert.match(http, /if \(connection\.contentLength > cap\) bodyTruncated = true/);
  assert.match(http, /if \(remaining <= 0\) \{ bodyTruncated = true; break \}/);
});


test('phase29: collection name and id selectors reject overlong or silently normalized values', () => {
  const collection = block(http, 'fun collection(body: JSONObject)', 'fun inspect(body: JSONObject)');
  assert.match(collection, /require\(name\.isNotBlank\(\) && name\.length <= MAX_COLLECTION_NAME_CHARS\)/);
  assert.match(collection, /suppliedId\.isBlank\(\) \|\| \(suppliedId\.length <= MAX_COLLECTION_ID_CHARS && COLLECTION_ID\.matches\(suppliedId\)\)/);
  assert.match(collection, /id\.length <= MAX_COLLECTION_ID_CHARS && name\.length <= MAX_COLLECTION_NAME_CHARS/);
  assert.doesNotMatch(collection, /optString\("name", ""\)\.trim\(\)\.take\(100\)/);
  assert.doesNotMatch(collection, /replace\(Regex\("\[\^A-Za-z0-9_-\]"\), ""\)\.take\(64\)/);
});
