'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = __dirname;
const manager = fs.readFileSync(path.join(root, 'app/src/main/java/com/codespace/android/AndroidVscodeExtensionManager.kt'), 'utf8');
const kotlin = fs.readFileSync(path.join(root, 'app/src/main/java/com/codespace/android/MainActivity.kt'), 'utf8');
const bridge = fs.readFileSync(path.join(root, 'codespace-core-3.18.4/src-js/03-bridge-client.js'), 'utf8');
const tool = fs.readFileSync(path.join(root, 'codespace-core-3.18.4/src-js/08-tools.js'), 'utf8');
const workflow = fs.readFileSync(path.join(root, 'codespace-core-3.18.4/src-js/24-vscode-marketplace.js'), 'utf8');
const checks = [
  ['Only a direct public github.com repository URL is accepted', /uri\.scheme\.equals\("https"/.test(manager) && /uri\.host\.equals\("github\.com"/.test(manager) && /uri\.userInfo == null/.test(manager) && /uri\.query == null/.test(manager) && /uri\.fragment == null/.test(manager) && /parts\.size == 2/.test(manager)],
  ['Draft and prerelease releases are rejected and an explicitly requested tag is matched exactly', /!release\.optBoolean\("draft"\)/.test(manager) && /!release\.optBoolean\("prerelease"\)/.test(manager) && /releaseTag == requestedTag/.test(manager)],
  ['Only a VSIX asset belonging to the selected GitHub repository is considered', /endsWith\("\.vsix"\)/.test(manager) && /isGithubReleaseAssetUrl\(assetUrl, repo, releaseTag, assetName\)/.test(manager) && /uri\.path\.regionMatches/.test(manager) && /parts\[0\] == releaseTag/.test(manager) && /parts\[1\] == assetName/.test(manager)],
  ['GitHub Release VSIX is accepted only with API SHA-256 digest, size, and downloaded-byte checks', /sha256:/i.test(manager) && /a-f0-9\]\{64\}/.test(manager) && /size !in 1\.\.MAX_VSIX_BYTES\.toLong\(\)/.test(manager) && /bytes\.size\.toLong\(\) == size/.test(manager) && /sha256\(bytes\)/.test(manager) && /actual\.equals\(expectedDigest, true\)/.test(manager)],
  ['GitHub source snapshots resolve the release tag to a full commit and download that immutable commit', /commits\/\$\{segment\(releaseTag\)\}/.test(manager) && /GIT_COMMIT_PATTERN\.matches\(commitSha\)/.test(manager) && /zipball\/\$commitSha/.test(manager)],
  ['Source ZIP downloads are bounded and use the common archive safety validator', /MAX_GITHUB_SOURCE_ZIP_BYTES = 20 \* 1024 \* 1024/.test(manager) && /validateArchive\(zip\)/.test(manager) && /MAX_FILES = 5000/.test(manager) && /MAX_TOTAL_UNCOMPRESSED/.test(manager)],
  ['Candidate approval is bound to exact checksum, package bytes are re-hashed before and after approval' , /expectedChecksum/.test(manager) && /sha256\(payload\.readBytes\(\)\)/.test(manager) && /approved extension package changed before installation/.test(manager)],
  ['Source ZIP extraction requires one safe root, canonical in-directory paths, no duplicate destinations and root package.json', /roots\.size == 1/.test(manager) && /GITHUB_ARCHIVE_ROOT_PATTERN/.test(manager) && /normalizeEntryPath\(relative\)/.test(manager) && /target\.path\.startsWith\(destination\.canonicalPath/.test(manager) && /require\(!target\.exists\(\)\)/.test(manager) && /File\(destination, "package\.json"\)\.isFile/.test(manager)],
  ['Source manifest identity, version, VS Code engine, browser entry and contribution limits are validated', /pkg\.optString\("publisher"\)/.test(manager) && /pkg\.optString\("name"\)/.test(manager) && /pkg\.optString\("version"\) != candidate\.version/.test(manager) && /engineCompatible\(engines\)/.test(manager) && /webCodeLooksCompatible\(code\)/.test(manager) && /SUPPORTED_CONTRIBUTIONS/.test(manager)],
  ['Source snapshot does not claim an external checksum or publisher signature', /integrityNote/.test(manager) && /checksumScope", "local-cache-only"/.test(manager) && /checksumVerified", false/.test(manager) && /publisherSignatureVerified", false/.test(manager) && /github-source-tls\+local-sha256/.test(manager)],
  ['GitHub network access is HTTPS-only, fixed-host, DNS-validated and TCP-pinned with redirects rechecked', /GITHUB_DOWNLOAD_HOSTS/.test(manager) && /AndroidNetworkGuard\.requirePublicHost\(current\.host\)/.test(manager) && /PinnedHostSocketFactory\(current\.host, approvedAddresses\)/.test(manager) && /GitHub download redirect left the trusted host allowlist/.test(manager) && /current\.protocol\.equals\("https"/.test(manager)],
  ['GitHub REST calls use the currently supported 2026-03-10 API version', /X-GitHub-Api-Version\", \"2026-03-10\"/.test(manager)],
  ['GitHub search and install each have explicit Android Local approval before the native manager is invoked', /requestExtensionApproval\("Search GitHub extension release\/source"/.test(kotlin) && /AndroidVscodeExtensionManager\.searchGithub/.test(kotlin) && /requestExtensionApproval\("Install VS Code extension"/.test(kotlin) && /AndroidVscodeExtensionManager\.candidateSummary/.test(kotlin)],
  ['AI workflow tries exact Open VSX version first, then requires an explicitly confirmed repository URL for fallback', /\/ext\/marketplace\/search/.test(workflow) && /if \(!candidate\)/.test(workflow) && /confirmed official public GitHub repositoryUrl is required/.test(workflow) && /\/ext\/marketplace\/github\/search/.test(workflow)],
  ['Android device bridge routes the GitHub fallback endpoint to the native device backend', /github\\\/search/.test(bridge) && /CS_DEVICE_EXTENSION_EP/.test(bridge)],
  ['AI tool schema documents the GitHub fallback and its integrity limits', /repositoryUrl: \{ type: 'string'/.test(tool) && /assetName: \{ type: 'string'/.test(tool) && /source snapshots have no independent publisher checksum\/signature/.test(tool)],
  ['Install approval text displays the exact digest and installed registry preserves a human-readable integrity explanation', /Package SHA-256:/.test(kotlin) && /GitHub Release API SHA-256 digest matched/.test(kotlin) && /Open VSX registry SHA-256 digest matched/.test(kotlin) && /No independent source checksum/.test(kotlin) && /integrityNote: installed\.integrityNote/.test(workflow)]
];
let failed = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  if (!ok) failed++;
}
console.log(`\nGitHub fallback verification: ${checks.length - failed}/${checks.length} source/security checks passed`);
if (failed) process.exitCode = 1;
