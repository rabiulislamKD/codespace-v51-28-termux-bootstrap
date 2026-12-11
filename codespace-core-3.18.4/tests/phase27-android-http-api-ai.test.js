'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '../..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const tools = read('codespace-core-3.18.4/src-js/08-tools.js');
const approvals = read('codespace-core-3.18.4/src-js/07-meters-approvals.js');
const bridge = read('codespace-core-3.18.4/src-js/09-browser-bridge.js');
const client = read('codespace-core-3.18.4/src-js/03-bridge-client.js');
const activity = read('app/src/main/java/com/codespace/android/MainActivity.kt');
const native = read('app/src/main/java/com/codespace/android/AndroidLocalHttpApi.kt');

const block = (source, start, end) => {
  const a = source.indexOf(start);
  assert.notEqual(a, -1, `missing start marker: ${start}`);
  const b = source.indexOf(end, a + start.length);
  assert.notEqual(b, -1, `missing end marker: ${end}`);
  return source.slice(a, b);
};

test('phase27: existing HTTP/API tools expose bounded Android Local behavior', () => {
  for (const name of ['http_request', 'api_collection', 'inspect_response']) {
    assert.ok(tools.includes(`name: '${name}'`), `missing existing AI tool ${name}`);
  }
  assert.match(tools, /Android Local, only public HTTPS on port 443 is supported/);
  assert.match(tools, /Android Local requires collection names of 1–100 characters, ids of 1–64 alphanumeric\/underscore\/hyphen characters, and saved URLs of at most 2,000 characters; it stores the collection in app-private no-backup storage encrypted with an Android Keystore AES-GCM key/);
  assert.match(tools, /at most 10 recent responses with a 2 MB aggregate body budget in memory/);
  assert.match(tools, /may reset when the Activity is recreated/);
});

test('phase27: shared AI tool handlers call the standard HTTP routes and preserve tool approvals', () => {
  const request = block(bridge, "case 'http_request': case 'api_test': {", "    case 'api_collection': {");
  const collection = block(bridge, "case 'api_collection': {", "    case 'inspect_response': {");
  const inspect = block(bridge, "case 'inspect_response': {", "    /* ---- 3.10: developer intelligence ---- */");
  assert.match(request, /await approve\(/);
  assert.match(request, /bApproved\('\/http\/request'/);
  assert.match(collection, /bApproved\('\/http\/collection'/);
  assert.match(collection, /action === 'run'/);
  assert.match(inspect, /bcall\('\/http\/inspect'/);
});

test('phase27: Android Local native routes implement the same HTTP endpoints', () => {
  assert.match(activity, /AndroidLocalHttpApi\(this\) \{ action, detail -> requestLocalApproval\(action, detail\) \}/);
  assert.match(activity, /"\/http\/request" -> localHttpApi\.request\(body\)/);
  assert.match(activity, /"\/http\/collection" -> localHttpApi\.collection\(body\)/);
  assert.match(activity, /"\/http\/inspect" -> localHttpApi\.inspect\(body\)/);
});

test('phase27: remote AI backends route Android workspace HTTP requests to the device', () => {
  assert.match(client, /CS_DEVICE_WORKSPACE_EP = \/\^\\\/\(termux\\\/\(status\|install\)\|web\\\/search\|http\\\/\(request\|collection\|inspect\)/);
  assert.match(client, /csDeviceCap\('localFiles'\).*CS_DEVICE_WORKSPACE_EP/s);
  assert.match(client, /csAndroidWorkspaceActive\(\)/);
});

test('phase27: network transport is HTTPS-only, public-host validated and DNS-pinned', () => {
  assert.match(native, /url\.protocol\.equals\("https", true\)/);
  assert.match(native, /url\.port in listOf\(-1, 443\)/);
  assert.match(native, /AndroidNetworkGuard\.requirePublicHost\(currentUrl\.host\)/);
  assert.match(native, /PinnedHostSocketFactory\(currentUrl\.host, pinned\)/);
  assert.match(native, /hostnameVerifier = HttpsURLConnection\.getDefaultHostnameVerifier\(\)/);
  assert.doesNotMatch(native, /HttpURLConnection\.setFollowRedirects|instanceFollowRedirects = true/);
});

test('phase27: redirects cannot leave the approved origin and response/request sizes are bounded', () => {
  assert.match(native, /MAX_REDIRECTS = 3/);
  assert.match(native, /Cross-origin redirects are blocked on Android Local/);
  assert.match(native, /MAX_REQUEST_BYTES = 1_000_000/);
  assert.match(native, /MAX_RESPONSE_BYTES = 2_000_000/);
  assert.match(native, /MAX_BODY_PREVIEW = 100_000/);
});

test('phase27: native request execution always requests approval without exposing header values', () => {
  assert.match(native, /if \(!approve\(approvalAction, details\)\)/);
  assert.match(native, /Headers: \"/);
  assert.ok(native.includes("headerEntries.joinToString(", ") { it.first }"));
  assert.match(native, /"cookie", "cookie2"/);
  assert.ok(native.includes("authorization"));
  assert.doesNotMatch(native, /Log\.[diew]\([^\n]*(headerEntries|headers\.toString\(\))/);
});

test('phase27: saved collections use app-private AtomicFile persistence and hide credentials in listings', () => {
  assert.match(native, /File\(context\.noBackupFilesDir, "api-collection\.json"\)/);
  assert.match(native, /AtomicFile\(collectionFile\)/);
  assert.match(native, /collectionAtomic\.startWrite\(\)/);
  assert.match(native, /collectionAtomic\.finishWrite\(stream\)/);
  assert.match(native, /collectionAtomic\.failWrite\(stream\)/);
  assert.match(native, /redactUrl\(item\.optString\("url"\)\)/);
  assert.match(native, /MAX_COLLECTION_ITEMS = 100/);
});

test('phase27: response inspection is bounded, in-memory and supports dot paths plus text search', () => {
  assert.match(native, /MAX_RECENT_RESPONSES = 10/);
  assert.match(native, /recentResponses\.add\(0,/);
  assert.match(native, /recentResponses\.removeAt\(recentResponses\.lastIndex\)/);
  assert.match(native, /fun inspect\(body: JSONObject\)/);
  assert.match(native, /jsonPath\(record\.json, path\)/);
  assert.match(native, /record\.body\.indexOf\(bounded\)/);
});

test('phase27: API response checks support status, body, JSON path, latency and headers', () => {
  const validation = block(native, 'private fun validateResponse(', 'private fun loadCollection()');
  for (const key of ['status', 'ok', 'contains', 'not_contains', 'json_path', 'equals', 'max_ms', 'header']) {
    assert.ok(validation.includes(`"${key}"`) || validation.includes(`"${key}`), `missing validation field ${key}`);
  }
});


test('phase27 second review: query parameters replace same-name URL values instead of creating ambiguous duplicates', () => {
  assert.match(native, /val baseUrl = validateUrl\(input\.optString\("url", ""\)\)/);
  assert.match(native, /URLDecoder\.decode\(encodedName, "UTF-8"\)/);
  assert.match(native, /decodedName !in replacementNames/);
  assert.match(native, /URL\(base\.protocol, base\.host, base\.port, file\)\.toExternalForm\(\)/);
});

test('phase27 second review: sensitive URL query values are redacted from response history and tool output', () => {
  assert.match(native, /ResponseRecord\(id, method, redactUrl\(currentUrl\.toExternalForm\(\)\)/);
  assert.match(native, /\.put\("url", redactUrl\(currentUrl\.toExternalForm\(\)\)\)/);
  assert.match(native, /SENSITIVE_QUERY_PARAMETER\.containsMatchIn\(decodedName\)/);
  assert.match(native, /token\|secret\|passw\|pwd\|api\[-_\]\?key/);
  assert.match(native, /refresh|oauth|private\[-_\]\?key/);
});

test('phase27 second review: redirects preserve GET and HEAD, convert only 301/302/303 non-GET methods, and retain 307/308 semantics', () => {
  assert.match(native, /status in setOf\(301, 302, 303\) && activeMethod !in setOf\("GET", "HEAD"\)/);
  assert.match(native, /REDIRECT_CODES = setOf\(301, 302, 303, 307, 308\)/);
});


test('phase27 second review: collection save and delete require explicit native approval without exposing stored values', () => {
  const collection = block(native, 'fun collection(body: JSONObject)', 'fun inspect(body: JSONObject)');
  assert.match(collection, /"save" -> \{/);
  assert.match(collection, /approve\("Save API request", details\)/);
  assert.match(collection, /Header names:/);
  assert.match(collection, /Credentials and body values are encrypted in app-private collection storage/);
  assert.match(collection, /"delete" -> \{/);
  assert.match(collection, /approve\("Delete API request"/);
});


test('phase27 second review: mutating API collection operations are not parallelized as read-only', () => {
  const readonly = approvals.match(/const READONLY = new Set\(\[(.*?)\]\);/s);
  assert.ok(readonly, 'missing read-only tool classification');
  assert.doesNotMatch(readonly[1], /api_collection/);
  assert.match(readonly[1], /inspect_response/);
});
