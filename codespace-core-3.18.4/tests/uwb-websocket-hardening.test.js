'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');

const root = path.resolve(__dirname, '../..');
const javaSource = path.join(root, 'app/src/main/java/com/codespace/android/UWBWebSocketFrameCodec.java');
const serverSource = fs.readFileSync(path.join(root, 'app/src/main/java/com/codespace/android/UWBWebSocketServer.kt'), 'utf8');
const authSource = fs.readFileSync(path.join(root, 'app/src/main/java/com/codespace/android/UWBAuthManager.kt'), 'utf8');
const handlerSource = fs.readFileSync(path.join(root, 'app/src/main/java/com/codespace/android/UWBMessageHandler.kt'), 'utf8');

function runCodecChecks() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uwb-ws-codec-'));
  const harness = path.join(dir, 'UWBFrameCodecSelfTest.java');
  fs.writeFileSync(harness, `package com.codespace.android;
import java.nio.ByteBuffer;
public final class UWBFrameCodecSelfTest {
  static byte[] frame(int opcode, byte[] payload) {
    byte[] mask = new byte[]{1,2,3,4};
    int h = payload.length < 126 ? 2 : 4;
    ByteBuffer b = ByteBuffer.allocate(h + 4 + payload.length);
    b.put((byte)(0x80 | opcode));
    if (payload.length < 126) b.put((byte)(0x80 | payload.length));
    else { b.put((byte)0xFE); b.putShort((short)payload.length); }
    b.put(mask);
    for (int i=0;i<payload.length;i++) b.put((byte)(payload[i]^mask[i&3]));
    return b.array();
  }
  static void expectBad(byte[] bytes, String label) {
    try { UWBWebSocketFrameCodec.decode(ByteBuffer.wrap(bytes)); throw new AssertionError("expected invalid frame: " + label); }
    catch (IllegalArgumentException expected) {}
  }
  public static void main(String[] args) {
    byte[] text = "hello".getBytes(java.nio.charset.StandardCharsets.UTF_8);
    UWBWebSocketFrameCodec.Frame f = UWBWebSocketFrameCodec.decode(ByteBuffer.wrap(frame(1,text)));
    if (f == null || f.opcode != 1 || !java.util.Arrays.equals(text,f.payload)) throw new AssertionError("masked text decode");
    ByteBuffer partial = ByteBuffer.wrap(new byte[]{(byte)0x81,(byte)0x85,1,2});
    if (UWBWebSocketFrameCodec.decode(partial) != null || partial.position()!=0) throw new AssertionError("partial frame must rewind");
    expectBad(new byte[]{(byte)0x81,0x01}, "unmasked");
    expectBad(new byte[]{0x01,(byte)0x81,1,2,3,4,0}, "fragmented");
    expectBad(new byte[]{(byte)0x89,(byte)0xFE,0,126,1,2,3,4}, "oversized control");
    expectBad(new byte[]{(byte)0x81,(byte)0xFF,0,0,0,0,0,4,0,1,1,2,3,4}, "oversized 64-bit length");
    byte[] closeOne = frame(8,new byte[]{1}); expectBad(closeOne, "invalid close payload");
    byte[] invalidUtf8 = frame(1,new byte[]{(byte)0xC3,0x28}); expectBad(invalidUtf8, "invalid UTF-8");
    System.out.println("UWB WebSocket codec checks: 8 passed");
  }
}`);
  try {
    cp.execFileSync('javac', ['-d', dir, javaSource, harness], { stdio: 'pipe' });
    const output = cp.execFileSync('java', ['-cp', dir, 'com.codespace.android.UWBFrameCodecSelfTest'], { encoding: 'utf8' });
    assert.match(output, /8 passed/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('UWB WebSocket frame codec enforces masking, flags, lengths and control-frame rules', () => runCodecChecks());
test('UWB server caps connections, handshake/idle time and outbound bytes', () => {
  assert.match(serverSource, /MAX_CONNECTIONS\s*=\s*8/);
  assert.match(serverSource, /MAX_OUTBOUND_QUEUE_BYTES\s*=\s*1024L\s*\*\s*1024L/);
  assert.match(serverSource, /HANDSHAKE_TIMEOUT_MS\s*=\s*10_000L/);
  assert.match(serverSource, /IDLE_TIMEOUT_MS\s*=\s*5\s*\*\s*60_000L/);
  assert.match(serverSource, /UWBWebSocketFrameCodec\.decode/);
  assert.match(serverSource, /sec-websocket-version/);
  assert.match(serverSource, /payload\.size < 65536/);
  assert.match(serverSource, /putLong\(payload\.size\.toLong\(\)\)/);
  assert.match(serverSource, /Response exceeded the WebSocket output limit/);
});
test('UWB RPCs revalidate the handshake-bound session on each request', () => {
  assert.match(serverSource, /validateSessionToken\(conn\.sessionToken\)/);
  assert.match(handlerSource, /validateSessionToken\(conn\.sessionToken\)/);
  assert.match(serverSource, /conn\.sessionToken\s*=\s*token/);
});
test('UWB refresh rejects expired sessions and active session storage is capped', () => {
  assert.match(authSource, /MAX_ACTIVE_SESSIONS\s*=\s*64/);
  assert.match(authSource, /expiresAt",\s*0L\)\s*<=\s*now/);
  assert.match(authSource, /Too many active sessions/);
  assert.match(authSource, /put\(\"stream\"\)/);
});
test('UWB WebSocket auth cannot create sessions or revoke another client token', () => {
  assert.doesNotMatch(handlerSource, /AUTH_SESSION/);
  assert.match(handlerSource, /AUTH_REFRESH -> handleAuthRefresh\(conn\.sessionToken, id\)/);
  assert.match(handlerSource, /AUTH_REVOKE -> handleAuthRevoke\(conn\)/);
  assert.doesNotMatch(handlerSource, /conn\.closeAfterWrite = true/);
  assert.match(serverSource, /sendJson\(conn, response, closeAfterWrite\)/);
  assert.match(serverSource, /if \(writeFailed \|\| closeAfterFlush\) closeConnection/);
});

test('UWB file reads return bounded resumable chunks', () => {
  const fileSource = fs.readFileSync(path.join(root, 'app/src/main/java/com/codespace/android/UWBFileOperations.kt'), 'utf8');
  const protocolSource = fs.readFileSync(path.join(root, 'app/src/main/java/com/codespace/android/UWBProtocol.kt'), 'utf8');
  assert.match(protocolSource, /MAX_READ_CHUNK_BYTES\s*=\s*60\s*\*\s*1024/);
  assert.match(fileSource, /put\(\"nextOffset\", nextOffset\)/);
  assert.match(fileSource, /put\(\"eof\", eof\)/);
});
test('UWB stream RPC is wired end-to-end with bounded concurrency and queue backpressure', () => {
  assert.match(handlerSource, /Method\.STREAM_FILE -> handleStreamFile/);
  assert.match(handlerSource, /Semaphore\(UWBProtocol\.Limits\.MAX_CONCURRENT_STREAMS\)/);
  assert.match(handlerSource, /queuedBytes\.get\(\) > 512L \* 1024L/);
  assert.match(handlerSource, /Method\.STREAM_FILE/);
  assert.match(handlerSource, /put\(UWBProtocol\.Capability\.STREAM, true\)/);
  assert.match(handlerSource, /put\(\"maxConcurrentStreams\", UWBProtocol\.Limits\.MAX_CONCURRENT_STREAMS\)/);
  const fileSource = fs.readFileSync(path.join(root, 'app/src/main/java/com/codespace/android/UWBFileOperations.kt'), 'utf8');
  assert.match(fileSource, /chunkSize.*coerceIn\(4 \* 1024, 64 \* 1024\)/s);
  assert.match(fileSource, /MAX_FILE_SIZE/);
});
test('UWB connector sends heartbeats and refreshes sessions before expiry', () => {
  const clientSource = fs.readFileSync(path.join(root, 'app/src/main/assets/codespace-web/js/uwb-connector.js'), 'utf8');
  assert.match(clientSource, /heartbeatIntervalMs\s*=\s*30\s*\*\s*1000/);
  assert.match(clientSource, /sessionRefreshIntervalMs\s*=\s*50\s*\*\s*60\s*\*\s*1000/);
  assert.match(clientSource, /call\('auth_refresh'/);
  assert.match(clientSource, /if \(!wasCurrentSocket\) return/);
});
