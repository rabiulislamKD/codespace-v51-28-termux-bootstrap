'use strict';
/* Phase 3: Android native bridge routing and WebView iframe isolation regression tests. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..', '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const client = read('codespace-core-3.18.4/src-js/03-bridge-client.js');
const editor = read('codespace-core-3.18.4/src-js/15-editor.js');
const extensions = read('codespace-core-3.18.4/src-js/24-vscode-marketplace.js');
const main = read('app/src/main/java/com/codespace/android/MainActivity.kt');

function declaredRegex(source, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = source.match(new RegExp('const ' + escaped + ' = (\\/\\^.*\\$\\/);'));
  assert.ok(match, `missing ${name} declaration`);
  return vm.runInNewContext('(' + match[1] + ')');
}

test('phase3: Android local-workspace routing includes all native Node/Python package operations', () => {
  const routes = declaredRegex(client, 'CS_DEVICE_WORKSPACE_EP');
  for (const pathName of [
    '/runtime/node/packages/status', '/runtime/node/packages/list',
    '/runtime/node/packages/install', '/runtime/node/packages/remove',
    '/runtime/python/packages/list', '/runtime/python/packages/install',
    '/runtime/python/packages/remove'
  ]) assert.equal(routes.test(pathName), true, `must route ${pathName} to the Android workspace`);
  for (const pathName of [
    '/runtime/node/debug/start', '/runtime/node/debug/targets',
    '/runtime/node/debug/connect', '/runtime/node/debug/request',
    '/runtime/node/debug/events', '/runtime/node/debug/disconnect'
  ]) assert.equal(routes.test(pathName), true, `must route ${pathName} to the Android debugger`);
  assert.equal(routes.test('/runtime/node/debug/not-a-route'), false, 'unknown debug operations must not be captured');
});

test('phase3: each newly device-routed package/debug endpoint has an exact Kotlin route', () => {
  for (const route of [
    '/runtime/node/packages/status', '/runtime/node/packages/list',
    '/runtime/node/packages/install', '/runtime/node/packages/remove',
    '/runtime/python/packages/list', '/runtime/python/packages/install',
    '/runtime/python/packages/remove', '/runtime/node/debug/start',
    '/runtime/node/debug/targets', '/runtime/node/debug/connect',
    '/runtime/node/debug/request', '/runtime/node/debug/events',
    '/runtime/node/debug/disconnect'
  ]) assert.ok(main.includes('"' + route + '"'), `missing Android native route ${route}`);
  assert.match(client, /csDeviceCap\('localFiles'\) && CS_DEVICE_WORKSPACE_EP\.test\(pathname\)/);
  assert.match(client, /csAndroidWorkspaceActive\(\)/);
});

test('phase3: native file metadata alias is implemented and unsupported stream is not misrouted as a local-file API', () => {
  const localFiles = declaredRegex(client, 'CS_LOCAL_FILE_EP');
  assert.equal(localFiles.test('/fs/stat'), true);
  assert.equal(localFiles.test('/fs/metadata'), true);
  assert.equal(localFiles.test('/fs/stream'), false);
  assert.match(main, /"\/fs\/stat",\s*"\/fs\/metadata"\s*->\s*if \(hasSafWorkspace\(\)\) safFsStat/);
  assert.match(client, /'\/fs\/stream': 'streamFile'/, 'UWB retains its distinct stream transport mapping');
});

test('phase3: Android live/proxy pages are routed out of the bridge-enabled IDE WebView', () => {
  const helper = editor.slice(editor.indexOf('function routeAndroidExternalPageToNativeBrowser'), editor.indexOf('function navigateLive'));
  assert.match(helper, /if \(!ANDROID_NATIVE_BROWSER\) return false/);
  assert.match(helper, /navigateEmbedded\(url, remember\)/);
  const live = editor.slice(editor.indexOf('function navigateLive'), editor.indexOf('function navigateProxy'));
  const proxy = editor.slice(editor.indexOf('function navigateProxy'), editor.indexOf('async function navigateEmbedded'));
  assert.ok(live.indexOf('routeAndroidExternalPageToNativeBrowser(url, remember)') < live.indexOf("$('bFrame').src = url"));
  assert.ok(proxy.indexOf('routeAndroidExternalPageToNativeBrowser(url, remember)') < proxy.indexOf("$('bFrame').src = '/browse?url='"));
  const embedded = editor.slice(editor.indexOf('async function navigateEmbedded'), editor.indexOf('function embeddedReady'));
  assert.match(embedded, /if \(ANDROID_NATIVE_BROWSER\)/);
  assert.match(embedded, /window\.CodeSpaceNative\.browserNavigate\(url\)/);
  const browserFactory = main.slice(main.indexOf('private fun newWebView()'), main.indexOf('private fun safeDiagnosticUrl'));
  assert.doesNotMatch(browserFactory, /addJavascriptInterface/,
    'the separate native Browser WebView must not receive the privileged IDE JavaScript bridge');
  assert.match(main, /appWeb = WebView\(this\)\.apply[\s\S]{0,1200}addJavascriptInterface\(NativeAgentBridge\(\), "CodeSpaceNative"\)/,
    'the bridge should remain confined to the IDE appWeb');
});

test('phase3: Android extension webviews requesting scripts become inert static previews', () => {
  assert.match(extensions, /const androidScriptBlocked=!!\(window\.CodeSpaceNative&&typeof window\.CodeSpaceNative\.localApiCall==='function'&&requestedScripts\)/);
  assert.match(extensions, /const optionScripts=requestedScripts&&!androidScriptBlocked/);
  assert.match(extensions, /frame\.setAttribute\('sandbox',optionScripts\?'allow-scripts allow-forms allow-popups':\(androidScriptBlocked\?'':'allow-forms'\)\)/);
  assert.match(extensions, /script-src 'none'; connect-src 'none'; frame-src 'none'; form-action 'none'/);
  assert.match(extensions, /if\(androidScriptBlocked\) vscodeMktStatus\(/);
});

test('phase3: legacy direct workspace/UWB bridge methods are no longer exported to JavaScript', () => {
  for (const name of ['localWorkspacePath', 'localRead', 'localList', 'uwbGetStatus',
    'uwbCreateSessionToken', 'uwbStartBridge', 'uwbStopBridge', 'uwbGetDeviceToken', 'uwbGetConnectionInfo']) {
    assert.doesNotMatch(main, new RegExp('@JavascriptInterface\\s+fun\\s+' + name + '\\b'), `${name} must not be a JavascriptInterface`);
  }
  assert.doesNotMatch(main, /\.put\("deviceToken",\s*deviceToken\)/, 'device tokens must not be included in activity bridge payloads');
});

test('phase3: /info runtime and shell probes are memoized within one response', () => {
  const info = main.slice(main.indexOf('"/info" -> {'), main.indexOf('// The sandbox tools are advertised', main.indexOf('"/info" -> {')));
  for (const call of ['androidShellStatus()', 'androidShellInventory()', 'localRuntimeStatus()', 'androidShellDescription()']) {
    const count = info.split(call).length - 1;
    assert.equal(count, 1, `${call} should be evaluated exactly once per /info response`);
  }
  assert.match(info, /\.put\("node", runtimeStatus\.optJSONObject\("node"\)\)/);
  assert.match(info, /\.put\("python", runtimeStatus\.optJSONObject\("python"\)\)/);
});
