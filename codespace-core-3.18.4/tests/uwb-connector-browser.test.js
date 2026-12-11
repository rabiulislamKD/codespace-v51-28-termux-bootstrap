'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'src-js/uwb-connector.js'), 'utf8');

class FakeWebSocket {
  static OPEN = 1;
  static CLOSED = 3;
  static instances = [];
  constructor(url) { this.url = url; this.readyState = 0; FakeWebSocket.instances.push(this); }
  open() { this.readyState = FakeWebSocket.OPEN; this.onopen?.(); }
  send(payload) { this.lastSent = JSON.parse(payload); }
  receive(message) { this.onmessage?.({ data: JSON.stringify(message) }); }
  close(code = 1000, reason = '') {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }
}

function loadBrowserConnector() {
  FakeWebSocket.instances = [];
  let timerId = 0;
  const activeTimers = new Set();
  const timers = new Map();
  const intervals = new Map();
  const context = {
    window: {}, WebSocket: FakeWebSocket, console: { log() {}, warn() {}, error() {} },
    setTimeout(fn, ms) { const id = ++timerId; activeTimers.add(id); timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { activeTimers.delete(id); timers.delete(id); },
    setInterval(fn, ms) { const id = ++timerId; activeTimers.add(id); intervals.set(id, { fn, ms }); return id; },
    clearInterval(id) { activeTimers.delete(id); intervals.delete(id); }
  };
  vm.runInNewContext(source, context, { filename: 'uwb-connector.js' });
  return {
    connector: context.window.UWBConnector, activeTimers, context,
    runTimer(ms) { const entry = [...timers.entries()].find(([, timer]) => timer.ms === ms); assert.ok(entry, `missing ${ms}ms timer`); const [id, timer] = entry; timers.delete(id); activeTimers.delete(id); timer.fn(); },
    runInterval(ms) { const entry = [...intervals.entries()].find(([, timer]) => timer.ms === ms); assert.ok(entry, `missing ${ms}ms interval`); entry[1].fn(); }
  };
}

test('browser dynamic import registers a callable connector on window', () => {
  const { connector } = loadBrowserConnector();
  assert.ok(connector);
  assert.equal(typeof connector.connect, 'function');
  assert.equal(typeof connector.call, 'function');
  assert.equal(typeof connector.isConnected, 'function');
});

test('UWB response and AbortSignal settle requests and clear their timeout handles', async () => {
  const { connector, activeTimers } = loadBrowserConnector();
  const connecting = connector.connect('ws://127.0.0.1:18764', 'test-token');
  const socket = FakeWebSocket.instances.at(-1);
  socket.open();
  await connecting;

  const response = connector.call('ping', { t: 1 });
  const request = socket.lastSent;
  assert.equal(activeTimers.size, 3, 'heartbeat and session-refresh intervals plus request timeout');
  socket.receive({ id: request.id, result: { pong: true } });
  assert.equal((await response).pong, true);
  assert.equal(activeTimers.size, 2, 'successful response must clear its 60-second timeout');

  const controller = new AbortController();
  const aborted = connector.call('ping', { t: 2 }, controller.signal);
  assert.equal(activeTimers.size, 3);
  controller.abort();
  await assert.rejects(aborted, /aborted/i);
  assert.equal(activeTimers.size, 2, 'aborted request must clear its 60-second timeout');
  connector.disconnect();
  assert.equal(activeTimers.size, 0, 'disconnect clears heartbeat and session-refresh intervals');
});

test('a socket closed before onopen rejects connect and permits a later retry', async () => {
  const { connector, activeTimers } = loadBrowserConnector();
  const failedConnect = connector.connect('ws://127.0.0.1:18764', 'test-token');
  const first = FakeWebSocket.instances.at(-1);
  first.close(1006, 'connect failed');
  await assert.rejects(failedConnect, /closed before connecting/i);

  const nextConnect = connector.connect('ws://127.0.0.1:18764', 'test-token');
  const second = FakeWebSocket.instances.at(-1);
  assert.notEqual(second, first);
  second.open();
  await nextConnect;
  connector.disconnect();
  assert.equal(activeTimers.size, 0, 'disconnect must clear reconnect timers');
});


test('connection handshake has a bounded timeout and clears it on settlement', async () => {
  const { connector, activeTimers, runTimer } = loadBrowserConnector();
  const connecting = connector.connect('ws://127.0.0.1:18764', 'test-token');
  assert.equal(activeTimers.size, 1);
  runTimer(20000);
  await assert.rejects(connecting, /connection timed out/i);
  connector.disconnect();
  assert.equal(activeTimers.size, 0, 'timeout, reconnect and disconnect timers must all be cleared');
});


test('heartbeat and session refresh send protocol requests on the active socket', async () => {
  const { connector, runInterval } = loadBrowserConnector();
  const connecting = connector.connect('ws://127.0.0.1:18764', 'test-token');
  const socket = FakeWebSocket.instances.at(-1);
  socket.open();
  await connecting;
  runInterval(30000);
  assert.equal(socket.lastSent.method, 'ping');
  socket.receive({ id: socket.lastSent.id, result: { pong: true } });
  runInterval(50 * 60 * 1000);
  assert.equal(socket.lastSent.method, 'auth_refresh');
  socket.receive({ id: socket.lastSent.id, result: { expiresIn: 3600000 } });
  connector.disconnect();
});

test('stale socket close events do not clear the current socket heartbeat timers', async () => {
  const { connector, activeTimers } = loadBrowserConnector();
  const firstConnect = connector.connect('ws://127.0.0.1:18764', 'test-token');
  const first = FakeWebSocket.instances.at(-1);
  first.open();
  await firstConnect;
  // Force an intentional reconnect through the public disconnect/connect lifecycle.
  connector.disconnect();
  const secondConnect = connector.connect('ws://127.0.0.1:18764', 'test-token');
  const second = FakeWebSocket.instances.at(-1);
  second.open();
  await secondConnect;
  const before = activeTimers.size;
  first.close(1000, 'late close');
  assert.equal(activeTimers.size, before);
  connector.disconnect();
});


test('stream_file uses a longer request deadline for bounded large-file transfers', async () => {
  const { connector, runTimer } = loadBrowserConnector();
  const connecting = connector.connect('ws://127.0.0.1:18764', 'test-token');
  const socket = FakeWebSocket.instances.at(-1);
  socket.open();
  await connecting;
  const pending = connector.streamFile('large.bin');
  assert.equal(socket.lastSent.method, 'stream_file');
  runTimer(10 * 60 * 1000);
  await assert.rejects(pending, /request timeout/i);
  connector.disconnect();
});

test('readFile transparently assembles bounded chunks while readFileChunk exposes one chunk', async () => {
  const { connector } = loadBrowserConnector();
  const connecting = connector.connect('ws://127.0.0.1:18764', 'test-token');
  const socket = FakeWebSocket.instances.at(-1);
  socket.open();
  await connecting;

  const readPromise = connector.readFile('large.txt');
  const first = socket.lastSent;
  assert.equal(first.method, 'read_file');
  assert.equal(first.params.length, 60 * 1024);
  assert.equal(first.params.offset, 0);
  socket.receive({ id: first.id, result: { content: 'hello ', size: 6, offset: 0, nextOffset: 6, eof: false, truncated: true } });
  await Promise.resolve();
  const second = socket.lastSent;
  assert.equal(second.method, 'read_file');
  assert.equal(second.params.offset, 6);
  socket.receive({ id: second.id, result: { content: 'world', size: 5, offset: 6, nextOffset: 11, eof: true, truncated: false } });
  const whole = await readPromise;
  assert.equal(whole.content, 'hello world');
  assert.equal(whole.size, 11);
  assert.equal(whole.eof, true);
  assert.equal(whole.truncated, false);

  const chunkPromise = connector.readFileChunk('large.txt', { offset: 11, length: 4 });
  const chunkRequest = socket.lastSent;
  assert.equal(chunkRequest.params.offset, 11);
  assert.equal(chunkRequest.params.length, 4);
  socket.receive({ id: chunkRequest.id, result: { content: 'next', size: 4, offset: 11, nextOffset: 15, eof: true, truncated: false } });
  assert.equal((await chunkPromise).content, 'next');
  connector.disconnect();
});


test('readFile paginates explicit lengths larger than the native chunk cap without over-reading', async () => {
  const { connector } = loadBrowserConnector();
  const connecting = connector.connect('ws://127.0.0.1:18764', 'test-token');
  const socket = FakeWebSocket.instances.at(-1);
  socket.open();
  await connecting;
  const requestedLength = 100000;
  const promise = connector.readFile('big.bin', { length: requestedLength, encoding: 'base64' });
  const first = socket.lastSent;
  assert.equal(first.params.length, 60 * 1024);
  socket.receive({ id: first.id, result: { content: 'A'.repeat(60 * 1024), size: 60 * 1024, nextOffset: 60 * 1024, eof: false, truncated: true } });
  await Promise.resolve();
  const second = socket.lastSent;
  assert.equal(second.params.offset, 60 * 1024);
  assert.equal(second.params.length, requestedLength - 60 * 1024);
  socket.receive({ id: second.id, result: { content: 'B'.repeat(requestedLength - 60 * 1024), size: requestedLength - 60 * 1024, nextOffset: requestedLength, eof: false, truncated: true } });
  const result = await promise;
  assert.equal(result.size, requestedLength);
  assert.equal(result.content.length, requestedLength);
  assert.equal(result.eof, false);
  assert.equal(result.truncated, true);
  connector.disconnect();
});
