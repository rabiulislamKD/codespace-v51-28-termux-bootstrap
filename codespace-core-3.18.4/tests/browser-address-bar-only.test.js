const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const androidWeb = path.join(root, '..', 'app', 'src', 'main', 'assets', 'codespace-web');
const read = file => fs.readFileSync(file, 'utf8');

const canonicalCss = read(path.join(root, 'css', '06-panels.css'));
const androidCss = read(path.join(androidWeb, 'css', '06-panels.css'));
const androidHtml = read(path.join(androidWeb, 'index.html'));
const canonicalHtml = read(path.join(root, 'my-chat-agent-v3.html'));
const mainSrc = read(path.join(root, '..', 'app', 'src', 'main', 'java', 'com', 'codespace', 'android', 'MainActivity.kt'));
const editorJs = read(path.join(root, 'src-js', '15-editor.js'));
const bridgeJs = read(path.join(root, 'src-js', '09-browser-bridge.js'));
const canonicalBundle = read(path.join(root, 'js', 'app.js'));
const androidBundle = read(path.join(androidWeb, 'js', 'app.js'));

test('browser title/URL line is hidden outside the address bar', () => {
  for (const [name, css] of [['canonical', canonicalCss], ['Android', androidCss]]) {
    assert.match(css, /#bInfo\{[^}]*\bdisplay\s*:\s*none\b/i, `${name} CSS hides #bInfo`);
  }
  // The address bar and its visible controls are unchanged.
  assert.match(androidHtml, /<input[^>]*id="bAddr"[^>]*inputmode="url"/);
  for (const id of ['bGo', 'bBack', 'bForward', 'bReload', 'bSecureIcon', 'bTabTitle', 'bStreamStatus', 'bErr']) {
    assert.ok(androidHtml.includes(`id="${id}"`), `Android browser UI retains ${id}`);
  }
  assert.match(mainSrc, /if\(a&&document\.activeElement!==a\)a\.value=\$u/);
  assert.match(editorJs, /\$\('bAddr'\)\.value = url/);
  assert.match(editorJs, /window\.CodeSpaceNative\.browserNavigate\(url\)/);
});

test('loading indicators and meaningful errors remain visible', () => {
  assert.match(androidHtml, /id="bStreamStatus"/);
  assert.match(androidHtml, /id="bErr"/);
  assert.match(mainSrc, /if\(s\)s\.textContent=\$st/);
  assert.match(editorJs, /\$\('bStreamStatus'\)\.textContent/);
  assert.match(editorJs, /\$\('bErr'\)\.textContent/);
  assert.doesNotMatch(androidCss, /#bStreamStatus\{[^}]*\bdisplay\s*:\s*none\b/i);
  assert.doesNotMatch(androidCss, /#bErr\{[^}]*\bdisplay\s*:\s*none\b/i);
});

test('Google sign-in navigation, cookies and native controls are unchanged', () => {
  assert.match(mainSrc, /CookieManager\.getInstance\(\)\.setAcceptCookie\(true\)/);
  assert.match(mainSrc, /CookieManager\.getInstance\(\)\.setAcceptThirdPartyCookies\(this, true\)/);
  assert.match(mainSrc, /val scheme = request\.url\.scheme\?\.lowercase\(\)/);
  assert.match(mainSrc, /if \(scheme != "https" && scheme != "http"\) return true/);
  assert.match(mainSrc, /@JavascriptInterface fun browserNavigate\(url: String\)/);
  assert.match(mainSrc, /@JavascriptInterface fun browserBack\(\)/);
  assert.match(mainSrc, /@JavascriptInterface fun browserForward\(\)/);
  assert.match(mainSrc, /@JavascriptInterface fun browserReload\(\)/);
  assert.match(bridgeJs, /case 'browser_open'/);
});

test('canonical and Android browser assets remain synchronized', () => {
  assert.equal(canonicalCss, androidCss);
  assert.equal(canonicalBundle, androidBundle);
  assert.match(canonicalHtml, /id="bAddr"/);
});
