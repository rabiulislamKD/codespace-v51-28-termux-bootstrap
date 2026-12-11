'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');
const server = read('app/src/main/java/com/codespace/android/UWBWebSocketServer.kt');
const handler = read('app/src/main/java/com/codespace/android/UWBMessageHandler.kt');
const fileOps = read('app/src/main/java/com/codespace/android/UWBFileOperations.kt');
const service = read('app/src/main/java/com/codespace/android/UWBBridgeService.kt');
const manifest = read('app/src/main/AndroidManifest.xml');
const connector = read('codespace-core-3.18.4/src-js/uwb-connector.js');
const bridgeClient = read('codespace-core-3.18.4/src-js/03-bridge-client.js');
const protocol = read('app/src/main/java/com/codespace/android/UWBProtocol.kt');

test('phase7: successful UWB RPC results are wrapped as JSON-RPC responses', () => {
  assert.match(handler, /val result = when \(method\)/);
  assert.match(handler, /result\.optString\("jsonrpc"\) == UWBProtocol\.JSONRPC_VERSION/);
  assert.match(handler, /UWBProtocol\.createResponse\(id, result\)/);
  assert.match(handler, /result\.has\("result"\) \|\| result\.has\("error"\)/);
});

test('phase7: outbound queue enqueue and OP_WRITE transitions share one lock', () => {
  const enqueue = server.slice(server.indexOf('private fun sendFrame'), server.indexOf('private fun write('));
  const writer = server.slice(server.indexOf('private fun write('), server.indexOf('private fun closeConnection'));
  assert.match(enqueue, /synchronized\(conn\)/);
  assert.match(enqueue, /conn\.writeQueue\.add\(frame\)/);
  assert.match(enqueue, /key\.interestOps\(SelectionKey\.OP_READ or SelectionKey\.OP_WRITE\)/);
  assert.match(writer, /synchronized\(conn\)/);
  assert.match(writer, /conn\.writeQueue\.isEmpty\(\)/);
  assert.match(writer, /key\.interestOps\(SelectionKey\.OP_READ\)/);
});

test('phase7: revoke acknowledgement is queued atomically with close-after-write', () => {
  const revoke = handler.slice(handler.indexOf('private fun handleAuthRevoke'), handler.indexOf('// ---- Bridge info ----'));
  assert.doesNotMatch(revoke, /closeAfterWrite\s*=/);
  assert.match(server, /method == UWBProtocol\.Method\.AUTH_REVOKE/);
  assert.match(server, /sendJson\(conn, response, closeAfterWrite\)/);
  assert.match(server, /if \(closeAfterWrite\) conn\.closeAfterWrite = true/);
});

test('phase7: stream cancellation bypasses blocked SAF workers and is bounded', () => {
  assert.match(protocol, /const val STREAM_CANCEL = "stream_cancel"/);
  const fastPath = server.slice(server.indexOf('if (method == UWBProtocol.Method.STREAM_CANCEL)'), server.indexOf('requestExecutor.execute'));
  assert.match(fastPath, /messageHandler\.cancelStream\(conn, params, id\)/);
  assert.match(handler, /private val maxPendingStreamCancels = 16/);
  assert.match(handler, /pendingStreamCancelTtlMs = 30_000L/);
  assert.match(handler, /private val streamLifecycleLock = Any\(\)/);
  assert.match(handler, /synchronized\(streamLifecycleLock\)/);
  assert.match(handler, /active\.cancelled\.set\(true\)/);
  assert.match(handler, /shouldCancel = \{ cancellation\.get\(\) \|\| !conn\.isOpen \}/);
  assert.match(fileOps, /checkCancelled\(\)/);
  assert.match(fileOps, /throw java\.util\.concurrent\.CancellationException/);
  const readFile = fileOps.slice(fileOps.indexOf('fun readFile'), fileOps.indexOf('fun writeFile'));
  const streamFile = fileOps.slice(fileOps.indexOf('fun streamFile'), fileOps.indexOf('// ============================================================\n    // Internal Helpers'));
  assert.doesNotMatch(readFile, /checkCancelled\(\)/);
  assert.match(streamFile, /shouldCancel\(\)/);
});

test('phase7: browser abort and stream timeout send stream_cancel for the original request ID', () => {
  assert.match(connector, /function sendStreamCancel\(streamId, socket = ws\)/);
  assert.match(connector, /method: 'stream_cancel'/);
  assert.match(connector, /if \(method === 'stream_file'\) sendStreamCancel\(id\)/);
  assert.match(connector, /streamFile: \(path, options = \{}, signal = null\) => call\('stream_file', \{ path, \.\.\.options \}, signal\)/);
  assert.match(bridgeClient, /uwbConnector\.streamFile\(streamPath, streamOptions, signal\)/);
});

test('phase7: UWB bridge uses connectedDevice foreground type and starts foreground before socket binding', () => {
  const uwbService = manifest.match(/<service android:name="\.UWBBridgeService"[^>]*>/)?.[0] || '';
  assert.match(uwbService, /android:foregroundServiceType="connectedDevice"/);
  assert.match(manifest, /android:name="android.permission.CHANGE_NETWORK_STATE"/);
  assert.match(manifest, /android:name="android.permission.FOREGROUND_SERVICE_CONNECTED_DEVICE"/);
  assert.doesNotMatch(uwbService, /PROPERTY_SPECIAL_USE_FGS_SUBTYPE/);
  assert.doesNotMatch(uwbService, /PROPERTY_DATA_SYNC_FGS_SUBTYPE/);
  assert.match(service, /FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE/);
  const startBridge = service.slice(service.indexOf('private fun startBridge'), service.indexOf('private fun enterForeground'));
  assert.ok(startBridge.indexOf('enterForeground("Starting")') < startBridge.indexOf('server.start()'));
  assert.match(startBridge, /if \(!server\.start\(\)\)/);
  assert.match(startBridge, /if \(webSocketServer\?\.isRunning\(\) == true\)/);
});

test('phase7: sticky UWB service restart restores the saved workspace and port', () => {
  assert.match(service, /null -> \{/);
  assert.match(service, /getString\(PREFS_WORKSPACE_URI, null\)/);
  assert.match(service, /getInt\(PREFS_PORT, 8080\)/);
  assert.match(service, /startBridge\(restoreIntent\)/);
  assert.match(service, /ACTION_STATUS -> \{[\s\S]*?return if \(webSocketServer\?\.isRunning\(\) == true\) START_STICKY else START_NOT_STICKY/);
  assert.match(server, /fun start\(\): Boolean/);
  assert.match(server, /runCatching \{ serverChannel\.close\(\) \}/);
});
