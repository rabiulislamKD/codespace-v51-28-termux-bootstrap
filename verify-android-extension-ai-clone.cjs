'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const root = __dirname;
const modulePath = path.join(root, 'codespace-core-3.18.4/src-js/24-vscode-marketplace.js');
const moduleText = fs.readFileSync(modulePath, 'utf8');
const bundle = fs.readFileSync(path.join(root, 'codespace-core-3.18.4/js/app.js'), 'utf8');
const androidBundle = fs.readFileSync(path.join(root, 'app/src/main/assets/codespace-web/js/app.js'), 'utf8');
const androidFragment = fs.readFileSync(path.join(root, 'app/src/main/assets/codespace-web/js/24-vscode-marketplace.js'), 'utf8');
const kotlin = fs.readFileSync(path.join(root, 'app/src/main/java/com/codespace/android/MainActivity.kt'), 'utf8');
const gradle = fs.readFileSync(path.join(root, 'app/build.gradle'), 'utf8');
const manager = fs.readFileSync(path.join(root, 'app/src/main/java/com/codespace/android/AndroidVscodeExtensionManager.kt'), 'utf8');
const bridge = fs.readFileSync(path.join(root, 'codespace-core-3.18.4/src-js/03-bridge-client.js'), 'utf8');
const tools = fs.readFileSync(path.join(root, 'codespace-core-3.18.4/src-js/08-tools.js'), 'utf8');
const dispatch = fs.readFileSync(path.join(root, 'codespace-core-3.18.4/src-js/09-browser-bridge.js'), 'utf8');
const checks = [
  ['Marketplace cards expose a Clone with AI action', /vscodeMktButton\('Clone with AI'/.test(moduleText)],
  ['AI request includes exact extension identity and version metadata', /id: String\(item\.id/.test(moduleText) && /version: String\(item\.version/.test(moduleText)],
  ['AI request explicitly invokes the Android extension-manager tool', /Use the ext_vscode_manager tool now/.test(moduleText) && /operation="install"/.test(moduleText)],
  ['AI instructions disclose the guarded GitHub fallback and source-snapshot integrity limitations', /GitHub fallback/.test(moduleText) && /source ZIP/.test(moduleText) && /no independent publisher checksum/.test(moduleText)],
  ['AI instructions require approval, checksum verification and honest result reporting', /external SHA-256 was verified/.test(moduleText) && /Never bypass or auto-approve/.test(moduleText) && /Do not claim full VS Code API parity/.test(moduleText)],
  ['Button uses the existing composer send pipeline', /Promise\.resolve\(send\(\)\)/.test(moduleText) && /input\.dispatchEvent\(new Event\('input'/.test(moduleText)],
  ['AI tool definition is exposed on Android with constrained operations', /name: 'ext_vscode_manager'/.test(tools) && /androidExtensionHost/.test(tools) && /operation: \{ type: 'string', enum: \['search', 'install', 'list', 'activate', 'test', 'uninstall'\]/.test(tools)],
  ['AI tool dispatch calls the real Marketplace manager implementation', /call\.name === 'ext_vscode_manager'/.test(dispatch) && /vscodeAiManageExtension\(a, sig\)/.test(dispatch)],
  ['Android bridge routes Marketplace actions to the device even in remote AI modes', /CS_DEVICE_EXTENSION_EP/.test(bridge) && /csDeviceCap\('extensions'\)/.test(bridge) && /activate\|asset\|test/.test(bridge)],
  ['Android extension network access is limited to fixed Open VSX and GitHub HTTPS hosts', /API_BASE = "https:\/\/open-vsx\.org\/api"/.test(manager) && /GITHUB_API_BASE = "https:\/\/api\.github\.com"/.test(manager) && /requestTrustedOpenVsx/.test(manager) && /requestTrustedGithub/.test(manager) && /GITHUB_DOWNLOAD_HOSTS/.test(manager)],
  ['Android Open VSX and GitHub HTTPS requests pin TCP sockets to DNS-validated IPs with TLS hostname checks', /AndroidNetworkGuard\.requirePublicHost\(current\.host\)/.test(manager) && /openConnection\(Proxy\.NO_PROXY\)/.test(manager) && /PinnedHostSocketFactory/.test(manager) && /delegate\.createSocket\(raw, expectedHost, port, true\)/.test(manager)],
  ['Open VSX registry SHA-256 is mandatory and cached packages are re-hashed before installation', /if \(downloadUrl\.isBlank\(\) \|\| sha256Url\.isBlank\(\)\) return null/.test(manager) && /checksumVerified/.test(manager) && /Cached extension package changed after Marketplace validation/.test(manager)],
  ['Runtime npm dependencies and extension-to-extension dependencies are rejected on Android Web host', /extensionDependencies/.test(manager) && /optJSONObject\(\"dependencies\"\)/.test(manager)],
  ['Installed extension storage and Marketplace candidate cache have explicit bounded quotas', /MAX_INSTALLED_EXTENSIONS = 24/.test(manager) && /MAX_INSTALLED_BYTES = 256L/.test(manager) && /MAX_CACHED_CANDIDATES = 24/.test(manager) && /MAX_CACHED_CANDIDATE_BYTES = 120L/.test(manager)],
  ['Already-installed extension identity is validated before a new-install quota is enforced', /if \(existingIsValid\) \{[\s\S]*?alreadyInstalled/.test(manager) && /existingIsValid[\s\S]*?MAX_INSTALLED_EXTENSIONS/.test(manager)],
  ['Candidate cache quota accounting captures size before deletion and install lifecycle is synchronized', /val removedBytes = file\.length\(\)\s+if \(file\.delete\(\)\) \{\s+totalBytes -= removedBytes/.test(manager) && /@Synchronized\s+fun install/.test(manager) && /INSTALLING_KEY_PATTERN/.test(manager)],
  ['Open VSX namespace flag is not represented as cryptographic publisher signature verification', /publisherSignatureVerified\", false/.test(manager) && /namespaceVerified/.test(manager) && /openVsxNamespaceVerified: item\.namespaceVerified === true/.test(moduleText) && /Publisher signature verification is always false/.test(moduleText)],
  ['VSIX package identity, VS Code engine and Web entry point are revalidated', /packageJson\.optString\("publisher"\)/.test(manager) && /engineCompatible\(engines\)/.test(manager) && /webCodeLooksCompatible\(code\)/.test(manager)],
  ['VSIX extraction rejects path traversal and enforces archive size/file bounds', /MAX_FILES = 5000/.test(manager) && /MAX_TOTAL_UNCOMPRESSED/.test(manager) && /Unsafe VSIX entry path/.test(manager) && /entry CRC checksum mismatch/.test(manager)],
  ['Extension code is not executed while installing and assets are hash-checked before worker load', /code has not run/.test(manager) && /browserSha256/.test(manager) && /Installed extension entry changed after package validation/.test(manager)],
  ['Node-only and desktop extensions are not reported as Android-compatible', /browserRaw\.isBlank\(\)/.test(manager) && /"hostType", "web"/.test(manager)],
  ['Native Open VSX, GitHub fallback, install, activation, command-test and uninstall routes have explicit approvals', /"\/ext\/marketplace\/search"/.test(kotlin) && /"\/ext\/marketplace\/github\/search"/.test(kotlin) && /"\/ext\/marketplace\/install"/.test(kotlin) && /"\/ext\/marketplace\/activate"/.test(kotlin) && /"\/ext\/marketplace\/test"/.test(kotlin) && /"\/ext\/marketplace\/uninstall"/.test(kotlin)],
  ['Extension actions always prompt explicitly even when the global permission mode is Allow all', /requestExtensionApproval\(/.test(kotlin) && /requestExtensionApproval\(\"Search VS Code extensions/.test(kotlin) && /requestExtensionApproval\(\"Run VS Code extension/.test(kotlin) && /This confirmation is always required for extension actions/.test(kotlin) && !/prefs\.getString\(\"uwb_perm_mode/.test(kotlin.slice(kotlin.indexOf('private fun requestExtensionApproval'), kotlin.indexOf('private fun requestLocalApproval')))],
  ['Installed extensions do not auto-activate when the page is opened', !/if \(!vscodeHosts\.has\(ext\.key\)\) \{ if \(ext\.hostType === 'node'\)/.test(moduleText) && /vscodeMktButton\('Activate'/.test(moduleText)],
  ['Android commands require a dedicated per-command approval before execution', /bcall\('\/ext\/marketplace\/test'/.test(moduleText)],
  ['Failed worker activation cleans up the failed host', /activationError.*vscodeHostStop\(ext\.key\)/.test(moduleText)],
  ['Generated desktop and Android bundles contain the AI tool and activation flow', /ext_vscode_manager/.test(bundle) && /ext_vscode_manager/.test(androidBundle) && /Activate/.test(androidBundle)],
  ['Android source fragment exactly mirrors the canonical Marketplace module', moduleText === androidFragment],
  ['GitHub release fallback requires a valid GitHub repository URL and rejects draft/prerelease releases', /parseGithubRepository\(body\.optString\(\"repositoryUrl\"/.test(manager) && /!release\.optBoolean\(\"draft\"\)/.test(manager) && /!release\.optBoolean\(\"prerelease\"\)/.test(manager)],
  ['GitHub release VSIX requires API SHA-256 digest, bounded size, exact asset URL, byte count and digest match', /sha256:\(\[a-f0-9\]\{64\}\)/i.test(manager) && /MAX_VSIX_BYTES/.test(manager) && /isGithubReleaseAssetUrl\(assetUrl, repo, releaseTag, assetName\)/.test(manager) && /bytes\.size\.toLong\(\) == size/.test(manager) && /actual\.equals\(expectedDigest, true\)/.test(manager)],
  ['GitHub source ZIP is fetched by immutable 40-character commit SHA, not a moving branch', /commits\/\$\{segment\(releaseTag\)\}/.test(manager) && /GIT_COMMIT_PATTERN\.matches\(commitSha\)/.test(manager) && /zipball\/\$commitSha/.test(manager)],
  ['Source ZIP integrity is honestly marked local-cache-only and publisher signature false', /checksumScope", "local-cache-only"/.test(manager) && /checksumVerified", false/.test(manager) && /publisherSignatureVerified", false/.test(manager) && /github-source-tls\+local-sha256/.test(manager)],
  ['GitHub ZIP extraction enforces safe single root, archive limits, canonical paths and root package.json', /validateArchive\(zip\)/.test(manager) && /roots\.size == 1/.test(manager) && /normalizeEntryPath\(relative\)/.test(manager) && /target\.path\.startsWith\(destination\.canonicalPath/.test(manager) && /package\.json/.test(manager)],
  ['Source archive is re-inspected after extraction before install is published', /inspectGithubSourceArchive\(payload, candidate/.test(manager) && /inspectExtracted\(staging, candidate, inspection\.checksumVerified/.test(manager) && /staging\.renameTo\(target\)/.test(manager)],
  ['GitHub requests pin validated public DNS answers, reject non-HTTPS and revalidate redirect hosts', /AndroidNetworkGuard\.requirePublicHost\(current\.host\)/.test(manager) && /GITHUB_DOWNLOAD_HOSTS/.test(manager) && /PinnedHostSocketFactory\(current\.host, approvedAddresses\)/.test(manager) && /GitHub download redirect left the trusted host allowlist/.test(manager)],
  ['The Android install approval accurately distinguishes Open VSX, GitHub Release and source-snapshot integrity', /github-release-sha256-verified/.test(kotlin) && /Open VSX registry SHA-256 digest/.test(kotlin) && /No independent source checksum/.test(kotlin)],
  ['Candidate checksum is shown at approval and rechecked against the cached payload before and after approval', /Package SHA-256:/.test(kotlin) && /candidateSummary/.test(manager) && /expectedChecksum/.test(manager) && /sha256\(payload\.readBytes\(\)\)/.test(manager) && /approved extension package changed before installation/.test(manager)],
  ['Marketplace UI and AI install flow pass the selected candidate key and exact SHA-256 digest', /candidateKey: item\.candidateKey, expectedChecksum: item\.checksum/.test(moduleText) && /candidateKey, expectedChecksum/.test(moduleText) && /valid cache key and SHA-256 digest/.test(moduleText)],
  ['Registry catalog rows remain visible when Android compatibility inspection rejects a candidate', /installable", false/.test(manager) && /compatible", false/.test(manager) && /results\.put\(catalogRow\)/.test(manager)],
  ['Catalog-only cards expose Clone with AI but disable manual Install', /item\.installable === false/.test(moduleText) && /install\.disabled = true/.test(moduleText) && /vscodeMktButton\('Clone with AI'/.test(moduleText)],
  ['Android app version is incremented to v51.28', /versionCode 31898/.test(gradle) && /versionName '3\.19\.1-android-v51\.28'/.test(gradle)]
];
for (const [name, ok] of checks) { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) process.exitCode = 1; }

// Exercise the actual Marketplace card render + click handler with a minimal DOM harness.
class FakeElement {
  constructor(tag) { this.tagName = tag; this.children = []; this.listeners = {}; this.style = {}; this.dataset = {}; this.className = ''; this.textContent = ''; this.disabled = false; }
  append(...items) { this.children.push(...items); }
  appendChild(item) { this.children.push(item); return item; }
  replaceChildren(...items) { this.children = [...items]; }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  setAttribute() {}
}
const resultsBox = new FakeElement('div');
const input = { value: '', focusCalled: false, dispatched: false, focus() { this.focusCalled = true; }, dispatchEvent() { this.dispatched = true; } };
let sentText = '';
const context = {
  document: { createElement: tag => new FakeElement(tag) },
  Event: class Event { constructor(type, options) { this.type = type; this.options = options; } },
  $: id => id === 'extMktResults' ? resultsBox : id === 'input' ? input : null,
  send: async () => { sentText = input.value; },
  vscodeMktStatus: () => {}
};
vm.createContext(context);
const start = moduleText.indexOf('function vscodeMktButton(');
const end = moduleText.indexOf('\nasync function vscodeMarketplaceSearch', start);
assert.ok(start >= 0 && end > start, 'marketplace render functions are extractable');
vm.runInContext(moduleText.slice(start, end), context);
context.vscodeMktRender([{ id: 'sample.publisher-ext', publisher: 'sample', displayName: 'Publisher Extension', version: '2.4.1', compatibilityLabel: 'Web compatible', hostType: 'web', apiVersion: '1.90.0', candidateKey: 'abc123' }]);
const card = resultsBox.children[0];
const actionGroup = card.children[2];
const aiButton = actionGroup.children[1];
assert.equal(aiButton.textContent, 'Clone with AI');
Promise.resolve(aiButton.listeners.click()).then(async () => {
  assert.match(sentText, /sample\.publisher-ext/);
  assert.match(sentText, /2\.4\.1/);
  assert.match(sentText, /ext_vscode_manager/);
  assert.match(sentText, /GitHub fallback/);
  assert.match(sentText, /Do not claim full VS Code API parity/);
  assert.equal(input.focusCalled, true);
  assert.equal(input.dispatched, true);
  console.log('PASS rendered Marketplace AI button sends selected extension metadata through chat composer');

  const managerStart = moduleText.indexOf('async function vscodeAiManageExtension(');
  const managerEnd = moduleText.indexOf('\nconst vscodeWebviewMessageCursor', managerStart);
  assert.ok(managerStart >= 0 && managerEnd > managerStart, 'AI manager workflow is extractable');
  const extension = { key: 'a'.repeat(24), id: 'sample.publisher-ext', version: '2.4.1', commands: [{ command: 'sample.publisher-ext.hello', title: 'Hello' }] };
  const openVsxCandidate = { id: extension.id, version: extension.version, candidateKey: 'e'.repeat(24), checksum: 'f'.repeat(64), checksumVerified: true, source: 'Open VSX' };
  let calls = [], commandFails = false, activationFails = false;
  const managerContext = {
    L: { bridgeUrl: 'codespace-native://local', deviceCapabilities: { extensions: true } },
    bcall: async (route, body) => {
      calls.push({ route, body });
      if (route === '/ext/marketplace/search') return { items: [openVsxCandidate] };
      if (route === '/ext/marketplace/install') return { ok: true, id: extension.id, version: extension.version, key: extension.key, source: 'Open VSX', checksumVerified: true, integrityStatus: 'sha256-verified' };
      if (route.endsWith('/installed')) return { items: [extension] };
      if (route.endsWith('/uninstall')) return { ok: true, removed: true };
      if (route.endsWith('/test')) return { ok: true, approved: true };
      throw new Error('Unexpected extension route: ' + route);
    },
    vscodeLoadInstalled: async () => {},
    vscodeHostStart: async () => { if (activationFails) throw new Error('activation denied'); return { ready: true, commands: new Set(['sample.publisher-ext.hello']) }; },
    vscodeRunCommand: async () => { calls.push({ route: '/ext/marketplace/test-command' }); if (commandFails) throw new Error('command test denied'); return 'smoke-pass'; },
    vscodeHostStop: async () => {}
  };
  vm.createContext(managerContext);
  vm.runInContext(moduleText.slice(managerStart, managerEnd), managerContext);
  let result = await managerContext.vscodeAiManageExtension({ operation: 'install', id: extension.id, version: extension.version });
  let parsed = JSON.parse(result.text);
  assert.equal(parsed.installed, true);
  assert.equal(parsed.activated, true);
  assert.equal(parsed.tested, true);
  assert.equal(parsed.checksumVerified, true);
  assert.ok(calls.some(x => x.route === '/ext/marketplace/install' && x.body.candidateKey === openVsxCandidate.candidateKey && x.body.expectedChecksum === openVsxCandidate.checksum));
  assert.ok(calls.some(x => x.route.endsWith('/search')) && calls.some(x => x.route.endsWith('/install')) && calls.some(x => x.route.endsWith('/test-command')));
  console.log('PASS AI manager install workflow checks exact version, install state, activation and a declared-command smoke test');

  calls = []; commandFails = true; activationFails = false;
  result = await managerContext.vscodeAiManageExtension({ operation: 'install', id: extension.id, version: extension.version });
  parsed = JSON.parse(result.text);
  assert.equal(parsed.installed, true);
  assert.equal(parsed.activated, true);
  assert.equal(parsed.tested, false);
  assert.match(parsed.testError, /command test denied/);
  console.log('PASS AI manager reports command-test failure without misreporting a successful activation');

  calls = []; commandFails = false; activationFails = true;
  result = await managerContext.vscodeAiManageExtension({ operation: 'install', id: extension.id, version: extension.version });
  parsed = JSON.parse(result.text);
  assert.equal(parsed.installed, true);
  assert.equal(parsed.activated, false);
  assert.equal(parsed.tested, false);
  assert.match(parsed.activationError, /activation denied/);
  console.log('PASS AI manager distinguishes package installation from failed activation and skips command testing');

  const githubRepo = 'https://github.com/sample/publisher-ext';
  const releaseCandidate = { id: extension.id, version: extension.version, candidateKey: 'b'.repeat(24), checksum: 'a'.repeat(64), source: 'GitHub Release VSIX', integrityStatus: 'github-release-sha256-verified', checksumVerified: true };
  const githubReleaseInstalled = { ...extension, source: 'GitHub Release VSIX', repositoryUrl: githubRepo, releaseTag: 'v2.4.1', sourceCommitSha: '', checksumVerified: true, integrityStatus: 'github-release-sha256-verified', integrityNote: 'GitHub Release API SHA-256 digest matched the downloaded VSIX; publisher signature is not verified.' };
  let fallbackCalls = [], capturedInstall = null;
  const fallbackContext = {
    L: { bridgeUrl: 'codespace-native://local', deviceCapabilities: { extensions: true } },
    bcall: async (route, body) => {
      fallbackCalls.push({ route, body });
      if (route === '/ext/marketplace/search') return { items: [] };
      if (route === '/ext/marketplace/github/search') return { source: 'GitHub Release', items: [releaseCandidate] };
      if (route === '/ext/marketplace/install') { capturedInstall = body; return { ok: true, id: extension.id, version: extension.version, key: extension.key, source: 'GitHub Release VSIX', checksumVerified: true, integrityStatus: 'github-release-sha256-verified', integrityNote: 'GitHub Release API SHA-256 digest matched the downloaded VSIX; publisher signature is not verified.', publisherSignatureVerified: false }; }
      if (route === '/ext/marketplace/installed') return { items: [githubReleaseInstalled] };
      if (route === '/ext/marketplace/test') return { ok: true, approved: true };
      throw new Error('Unexpected fallback route: ' + route);
    },
    vscodeLoadInstalled: async () => {},
    vscodeHostStart: async () => ({ ready: true, commands: new Set(['sample.publisher-ext.hello']) }),
    vscodeRunCommand: async () => 'github-release-smoke-pass',
    vscodeHostStop: async () => {}
  };
  vm.createContext(fallbackContext);
  vm.runInContext(moduleText.slice(managerStart, managerEnd), fallbackContext);
  result = await fallbackContext.vscodeAiManageExtension({ operation: 'install', id: extension.id, version: extension.version, repositoryUrl: githubRepo, tag: 'v2.4.1' });
  parsed = JSON.parse(result.text);
  assert.equal(parsed.installed, true);
  assert.equal(parsed.activated, true);
  assert.equal(parsed.tested, true);
  assert.equal(parsed.source, 'GitHub Release VSIX');
  assert.equal(parsed.integrityStatus, 'github-release-sha256-verified');
  assert.equal(parsed.publisherSignatureVerified, false);
  assert.match(parsed.integrityNote, /GitHub Release API SHA-256 digest matched/);
  assert.equal(capturedInstall.candidateKey, releaseCandidate.candidateKey);
  assert.equal(capturedInstall.expectedChecksum, releaseCandidate.checksum);
  assert.ok(fallbackCalls.some(x => x.route === '/ext/marketplace/github/search' && x.body.repositoryUrl === githubRepo && x.body.tag === 'v2.4.1'));
  console.log('PASS AI manager falls back from exact Open VSX miss to confirmed GitHub release and installs the exact returned candidate');

  const sourceSnapshotInstalled = { ...extension, source: 'GitHub Source Snapshot', repositoryUrl: githubRepo, releaseTag: 'v2.4.1', sourceCommitSha: 'c'.repeat(40), checksumVerified: false, integrityStatus: 'github-source-tls+local-sha256', integrityNote: 'No independent source checksum or publisher signature was available. SHA-256 protects only the local cache.' };
  const snapshotContext = {
    ...fallbackContext,
    bcall: async (route, body) => {
      if (route === '/ext/marketplace/search') return { items: [] };
      if (route === '/ext/marketplace/github/search') return { source: 'GitHub Source Snapshot', items: [{ ...releaseCandidate, candidateKey: 'd'.repeat(24), checksum: 'e'.repeat(64), source: 'GitHub Source Snapshot', checksumVerified: false, integrityStatus: 'github-source-tls+local-sha256' }] };
      if (route === '/ext/marketplace/install') return { ok: true, id: extension.id, version: extension.version, key: extension.key, source: 'GitHub Source Snapshot', checksumVerified: false, integrityStatus: 'github-source-tls+local-sha256', integrityNote: 'No independent source checksum or publisher signature was available. SHA-256 protects only the local cache.', sourceCommitSha: 'c'.repeat(40), publisherSignatureVerified: false };
      if (route === '/ext/marketplace/installed') return { items: [sourceSnapshotInstalled] };
      throw new Error('Unexpected source-snapshot route: ' + route);
    }
  };
  vm.createContext(snapshotContext);
  vm.runInContext(moduleText.slice(managerStart, managerEnd), snapshotContext);
  result = await snapshotContext.vscodeAiManageExtension({ operation: 'install', id: extension.id, version: extension.version, repositoryUrl: githubRepo, tag: 'v2.4.1' });
  parsed = JSON.parse(result.text);
  assert.equal(parsed.installed, true);
  assert.equal(parsed.tested, true);
  assert.equal(parsed.source, 'GitHub Source Snapshot');
  assert.equal(parsed.checksumVerified, false);
  assert.equal(parsed.integrityStatus, 'github-source-tls+local-sha256');
  assert.equal(parsed.publisherSignatureVerified, false);
  assert.equal(parsed.sourceCommitSha, 'c'.repeat(40));
  assert.match(parsed.integrityNote, /No independent source checksum/);
  console.log('PASS AI manager reports source-snapshot fallback as unverified externally, preserving the pinned commit and local-only integrity status');

  let noRepoGitHubCalls = 0;
  const noRepoContext = {
    ...fallbackContext,
    bcall: async route => {
      if (route === '/ext/marketplace/search') return { items: [] };
      if (route === '/ext/marketplace/github/search') { noRepoGitHubCalls++; return { items: [] }; }
      throw new Error('Unexpected route without repository URL: ' + route);
    }
  };
  vm.createContext(noRepoContext);
  vm.runInContext(moduleText.slice(managerStart, managerEnd), noRepoContext);
  result = await noRepoContext.vscodeAiManageExtension({ operation: 'install', id: extension.id, version: extension.version });
  parsed = JSON.parse(result.text);
  assert.equal(parsed.installed, false);
  assert.match(parsed.reason, /confirmed official public GitHub repositoryUrl is required/);
  assert.equal(noRepoGitHubCalls, 0);
  console.log('PASS AI manager refuses to guess a GitHub repository when the exact Open VSX version is missing');

  const missingDigestContext = {
    ...fallbackContext,
    bcall: async route => {
      if (route === '/ext/marketplace/search') return { items: [] };
      if (route === '/ext/marketplace/github/search') return { items: [{ id: extension.id, version: extension.version, candidateKey: 'f'.repeat(24) }] };
      throw new Error('Install must not run without a digest: ' + route);
    }
  };
  vm.createContext(missingDigestContext);
  vm.runInContext(moduleText.slice(managerStart, managerEnd), missingDigestContext);
  result = await missingDigestContext.vscodeAiManageExtension({ operation: 'install', id: extension.id, version: extension.version, repositoryUrl: githubRepo });
  assert.match(result.text, /valid cache key and SHA-256 digest/);
  console.log('PASS AI manager refuses candidates without a 24-hex cache key and 64-hex package digest');

  console.log(`\nClone with AI verification: ${checks.filter(x => x[1]).length}/${checks.length} source checks + 8 runtime checks passed`);
}).catch(error => { console.error(error); process.exitCode = 1; });
