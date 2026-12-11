# Android GitHub Extension Fallback — v51.28 Diagnostic Report

## Scope
Implemented the next Android-only CodeSpace extension workflow enhancement on the supplied v51.27 source archive. The existing Open VSX manager remains the primary source. GitHub is used only when the requested exact extension ID and version are not available from Open VSX and the AI workflow supplies an identified official public repository URL.

## Implementation

### GitHub Release VSIX path
- Calls the public GitHub Releases API (REST version `2026-03-10`) for the latest release or an explicitly supplied tag.
- Rejects draft and prerelease releases.
- Considers only `.vsix` release assets from the selected release and, when specified, the exact requested asset name.
- Requires the API asset `digest` to have the `sha256:<64 hex>` form and checks the downloaded byte count against the API size and the downloaded SHA-256 against that digest.
- Requires the asset URL path to match the confirmed repository, selected tag, and asset name.
- Reuses the common VSIX archive and Android Web-extension compatibility checks.

GitHub currently lists REST API version `2026-03-10` as its current supported version and documents the Release Asset API `digest` field and download behavior here: https://docs.github.com/en/rest/releases/assets
API version guidance: https://docs.github.com/en/rest/about-the-rest-api/api-versions

### GitHub source snapshot path
- Used only when there is no usable Release VSIX candidate.
- Resolves the selected release tag through the GitHub commit API and requires a full 40-hex commit SHA.
- Requests a ZIP archive for that immutable commit SHA rather than downloading a branch or moving tag directly.
- Requires one safe archive root, a root-level `package.json`, matching publisher/name/version, a supported VS Code engine range, and a prebuilt compatible `browser` entry. Repositories that need a build step or contain the extension in a nested package are not supported by this fallback.
- Does not execute repository scripts, install dependencies, or run package build commands.

GitHub recommends using commit IDs for reproducible source archive contents: https://docs.github.com/en/repositories/working-with-files/using-files/downloading-source-code-archives

### Android approval, cache and install integrity
- Added a device-native `/ext/marketplace/github/search` route and marked it as device-owned in the Android bridge.
- GitHub search and package installation each require a separate explicit Android permission prompt, even when the general permission mode is permissive.
- The install approval includes source provenance, selected tag/commit, package SHA-256 and a human-readable integrity explanation.
- The candidate key and exact SHA-256 are passed from AI/UI search results through the install call. `candidateSummary` checks the expected digest and re-hashes the app-private cached payload before the prompt. `install` checks the same caller-supplied digest again and re-hashes the payload after approval, then repeats archive/manifest/browser-entry validation after extraction. This closes the approval-to-install candidate substitution window found during second review.
- Installed records retain source, repository, release tag, commit, checksum scope, integrity status and explanation.

## Security boundaries and limitations
- Public GitHub repositories only; no GitHub authentication, private repositories, enterprise GitHub hosts, or arbitrary download hosts.
- GitHub API rate limits and access restrictions can prevent discovery/download.
- A Release VSIX digest verifies byte equality with the digest supplied by GitHub's Release API; this is not a publisher signature verification.
- A source ZIP has no independent publisher checksum or signature in this path. TLS authenticates the GitHub connection, the release tag is resolved to a commit, and the local SHA-256 protects the app-private cached copy only. The UI/report does not label it publisher-verified.
- The repository URL must be identified and confirmed by the AI workflow; this implementation does not cryptographically prove that a GitHub repository is owned by the VS Code publisher.
- Source archives must already contain a compatible, built Web extension at the repository root. No npm/pnpm/yarn/pip or build scripts run.
- Only the existing constrained Android Web Extension Host API/contribution subset is supported. Node, native, desktop-only, unsupported contributions, and extension dependencies remain rejected.
- The manager does not execute extension code while installing. Activation runs later in the existing restricted Web Worker flow after a separate approval, and command testing is separately approved. A one-command smoke test is not a security certification or exhaustive extension test.

## Source and test results

| Verification | Result |
|---|---:|
| AI Clone & Install verifier | 39/39 source checks + 8 mocked runtime checks passed |
| GitHub fallback verifier | 17/17 source/security checks passed |
| Android Local API verifier | 28/28 passed |
| Android SAF workspace verifier | 24/24 passed |
| Android extension-host verifier | 16/16 passed |
| VS Code Marketplace compatibility verifier | 24/24 passed |
| Android AI tool installer verifier | 15/15 passed |
| Browser bundle synchronization tests | 4/4 passed |
| Extension-host regression tests | 13/13 passed |
| JavaScript syntax checks | Passed for bridge, AI tools, Marketplace flow, and both new/updated verifier scripts |
| Android web bundle generation | Passed; 34 manifest modules generated and 35 source assets synchronized; generated desktop/Android bundles matched |
| Kotlin source compile | `AndroidNetworkGuard.kt` and `AndroidVscodeExtensionManager.kt` compiled with `kotlinc` against lightweight local `org.json` compile stubs |

### Inconclusive / not performed
- The `android-native-bridge.test.js` run printed 7 passing subtests but the Node test process did not terminate and was stopped by a 25-second timeout. It is not counted as a completed suite pass.
- The `kotlinc` run is a source/syntax check only; the JSON classes were lightweight compile stubs, not Android's real `org.json` implementation.
- A full Android Gradle build/APK build was not possible in this environment: no Gradle wrapper/executable or Android SDK environment was available.
- No emulator or physical Android device validation was performed.
- No real GitHub Release download, source ZIP download, or third-party extension installation was executed. Runtime workflow tests are mocked; live network and publisher behavior remain to be validated on-device.

## Independent second review
- Confirmed repository URL parsing allows only HTTPS `github.com` owner/repository URLs and rejects userinfo, query, fragment, unusual ports, extra path components, and invalid names.
- Confirmed every GitHub redirect re-enters the fixed-host, HTTPS, public-DNS and pinned-TCP validation path; response bodies are bounded.
- Confirmed package SHA-256 is bound to the selected cache key and is checked before and after the installation approval.
- Confirmed archive extraction uses canonical paths and rejects traversal, duplicate entries and excessive expansion; source extraction also requires a single safe root and root `package.json`.
- Confirmed source snapshot integrity is not mislabeled as external SHA-256 or publisher signature verification.
- Confirmed no extension execution is introduced into the installation step and the existing separate activation/command approval boundaries remain.
- Confirmed the only version-assertion updates are v51.28 and the supplied v51.27 source files were not deleted.

## Source delta against supplied v51.27 archive
- 14 existing files changed.
- 3 new files added: `verify-android-extension-github-fallback.cjs`, `CHANGELOG-V51.28-ANDROID-GITHUB-EXTENSION-FALLBACK.md`, and this diagnostic report.
- No files removed.
- Android version updated to `versionCode 31898`, `versionName 3.19.1-android-v51.28`.

**Status:** Source implementation and targeted static/mocked checks completed. APK/device validation remains outstanding.
