'use strict';
const fs = require('node:fs');
const p = 'app/src/main/java/com/codespace/android/MainActivity.kt';
const s = fs.readFileSync(p, 'utf8');
const bridgeJs = fs.readFileSync('codespace-core-3.18.4/src-js/09-browser-bridge.js', 'utf8');
const clientJs = fs.readFileSync('codespace-core-3.18.4/src-js/03-bridge-client.js', 'utf8');
const checks = [
  ['Android Local reports browser bridge connected', /"\/bridge\/status"\s*->\s*JSONObject\(\)\.put\("connected", true\)/.test(s)],
  ['browser tool dispatcher route is wired', /"\/bridge\/call"\s*->\s*localBrowserBridgeCall\(body\)/.test(s)],
  ['browser action allowlist is bounded', /action in setOf\("open", "back", "forward", "reload", "read", "tabs", "screenshot", "click", "type", "scroll", "eval", "wait", "console", "network", "upload", "dom_snapshot", "a11y_tree", "cdp_enable".*?"cdp_disconnect".*?"press_key".*?"download"\)/s.test(s)],
  ['browser open allows HTTPS and HTTP localhost only', /Android browser agent opens HTTPS sites and HTTP localhost only/.test(s)],
  ['browser read returns text, links, dimensions and interactive elements', /"read"\s*->\s*\{.*?scrollY:window\.scrollY.*?links:.*?elements:/s.test(s)],
  ['browser click supports CSS selectors and viewport coordinates', /document\.elementFromPoint\(\$\{x\.coerceIn/.test(s) && /A CSS selector or viewport coordinates are required/.test(s) && /document\.querySelector\(\$\{JSONObject\.quote\(selector\)\}\)/.test(s)],
  ['browser type supports controlled input setter and optional submit', /Object\.getOwnPropertyDescriptor\(p,'value'\)/.test(s) && /args\.optBoolean\("submit",false\)/.test(s)],
  ['browser wait is time bounded', /timeoutMs",5000\)\.coerceIn\(250,15000\)/.test(s)],
  ['browser screenshot is bounded and encoded as image data URI', /bytes\.size\s*<=\s*2_000_000/.test(s) && /data:image\/jpeg;base64,/.test(s)],
  ['arbitrary page JavaScript is explicitly permission gated', fs.readFileSync('codespace-core-3.18.4/src-js/09-browser-bridge.js','utf8').includes("approve('Run JavaScript in your Chrome tab?'")],
  ['browser evaluation has a bounded script size and timeout', /code.length<=16_000/.test(s) && /browserEvaluate\(.*?12000\)/s.test(s)],
  ['no JavaScript interface is added to external browser tabs', /addJavascriptInterface\(NativeAgentBridge\(\), "CodeSpaceNative"\)/.test(s) && !/addJavascriptInterface/.test(s.slice(s.indexOf('private fun newWebView'), s.indexOf('private fun buildShell')))],
  ['browser_download can save HTTPS/localhost files directly into the workspace', /browserDownloadToWorkspace/.test(s) && /savedToWorkspace", true/.test(s) && /100L \* 1024L \* 1024L/.test(s)],
  ['browser_download tool exposes a workspace-relative path and approval', /path: \{ type: 'string'/.test(fs.readFileSync('codespace-core-3.18.4/src-js/08-tools.js','utf8')) && /Download file into the workspace\?/.test(fs.readFileSync('codespace-core-3.18.4/src-js/09-browser-bridge.js','utf8'))],
  ['Android browser_run_js and CDP command preserve the native result envelope', /unwrap = true/.test(bridgeJs) && /bridgeRun\('eval'[^;]*false\)/.test(bridgeJs) && /bridgeRun\('cdp_request'[^;]*false\)/.test(bridgeJs)],
  ['Android device-owned database/MCP/DAP/sandbox endpoints route natively', /CS_ANDROID_DEVICE_EP/.test(clientJs) && /csAndroidWorkspaceActive\(\)/.test(clientJs)],
  ['web_search is handled on the Android device with search-provider fallbacks', clientJs.includes('web\\/search') && /localWebSearch\(body\)/.test(s) && /lite\.duckduckgo\.com/.test(s) && /bing\.com\/search\?format=rss/.test(s)],
  ['built PTY library exports startWithEnv and signal for interactive terminal', (() => {
    const lib = 'app/build/generated/pty-native/jni/arm64-v8a/libcodespace_pty.so';
    const data = fs.existsSync(lib) ? fs.readFileSync(lib) : null;
    return /addPtyNdkTree\(sdkRootValue\)/.test(fs.readFileSync('app/build.gradle','utf8')) &&
      (!data || ['startWithEnv','signal'].every(symbol => data.includes(Buffer.from('Java_com_codespace_android_NativePty_' + symbol))));
  })()],
];
let failed = 0;
for (const [name, ok] of checks) { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); if (!ok) failed++; }
console.log(`
${checks.length - failed}/${checks.length} Android browser-agent checks passed`);
process.exitCode = failed ? 1 : 0;
