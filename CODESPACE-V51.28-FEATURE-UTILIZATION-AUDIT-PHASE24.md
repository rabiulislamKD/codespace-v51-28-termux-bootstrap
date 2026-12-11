# CodeSpace v51.28 — Feature Utilization & AI Integration Audit (Phase 24)

**Baseline:** `CodeSpace-Android-v51.28-Audit-Phase23.zip`  
**Scope:** Android application/runtime source, Android Local workspace, shared AI tool registry/dispatcher, and the Agent Server comparison paths. Desktop-only capabilities are excluded from Android conclusions.

## 1. Executive result

Phase 24 found implemented functionality that was not reachable through the AI tool workflow, plus Android Local tool adapters that reported placeholders or only partial support.

The Phase 24 changes reconnect or clarify these paths:

1. The existing Project Understanding scanner is now available as a read-only `project_understand` AI tool. Android workspace-owned routing now sends the scan to the selected device folder even when the AI backend is remote.
2. The existing Phase 12 repair engine is now exposed through an explicit `autonomous_repair` AI tool. Ordinary Termux OpenCode chat remains on its existing CLI route. Phase 12 agent roles are bridge-only and fail closed when the AntiGem bridge cannot be used; they cannot fall through to the ordinary Termux CLI prompt path.
3. Android Local `find_unused_code` no longer returns a fake empty result. It reuses the existing source index, requires a fresh and demonstrably complete index, and reports heuristic candidates only. An unreadable file, truncation, stale index, or legacy index schema prevents an absence-of-reference conclusion.
4. Android Local `inspect_package` now uses the existing constrained npm metadata client after native user approval. It reads official registry metadata only; it does not download tarballs, install packages, or execute lifecycle scripts.
5. Android Local `format_code` remains unsupported and now reports this explicitly without presenting an irrelevant file-edit approval prompt. Android dependency audit likewise says `NOT RUN` instead of implying that `npm audit` was executed.

This is a source integration and regression result. It is **not** proof that every Android runtime feature is complete or that an APK/device build has passed.

## 2. Feature utilization matrix

| Feature / AI tool | Previous Android v51.28 state | Phase 24 result | Remaining boundary |
|---|---|---|---|
| `project_understand` | Scanner existed in native Android code, UI, and Agent Server, but there was no dedicated AI tool. A remote AI backend could route the Android-owned scan to the wrong backend workspace. | **Connected.** Added AI tool registration, dispatcher, read-only classification, response normalization for Android array vs Agent Server object manifest shapes, and local-workspace route. | Read-only heuristic inventory; it does not execute suggested commands or save project memory. Runtime scan on a physical device was not performed here. |
| `autonomous_repair` (Phase 12) | Engine was included/exported but lacked a live application tool callsite in current v51.28; an older implementation report described a composer interception that no longer existed. | **Connected explicitly.** Added dedicated repair AI tool. Ordinary Termux chat route is unchanged. Phase 12 requires AntiGem bridge and suppresses CLI fallback before prompt dispatch. | Requires working Android Local workspace, OpenCode/AntiGem bridge and model session; no live bridge/device repair was run in this audit. |
| `find_unused_code` | Android Local `/dev/unused` returned an empty list and `0` symbols, which could be mistaken for a successful scan. | **Implemented as bounded heuristic.** Reuses existing index. Requires fresh, complete current-schema index and readable source files. Results are capped and explicitly labelled candidates. | Not semantic dead-code analysis. Reflection, dynamic access, language visibility, generated code and comment/string occurrences are not resolved; never safe as automatic deletion proof. |
| `inspect_package` | Android Local returned a placeholder saying package inspection was unavailable. | **Connected to existing npm client.** Native approval, official HTTPS npm registry metadata, package/version/description/license/repository/homepage/dependencies/bin/lifecycle metadata and limited metadata flags. | Metadata review only, not a full vulnerability/security audit. No tarball, install or script execution. Network/registry availability is required. |
| `format_code` | Android Local native adapter returned `formatted:false`, exit `-1`; no compatible formatter execution path existed. | **Explicitly unsupported.** AI tool reports no Android formatter and confirms no files changed; avoids irrelevant edit approval. | Still needs an Android-compatible formatter engine and integration before it can be implemented. Agent Server/Desktop path is separate. |
| `dependency_analysis` | Android Local inventories selected manifests but has no native npm audit implementation. | **Partial and honest.** Manifest inventory remains; `audit:true` explicitly reports `Audit: NOT RUN`. | Add a supported Android-safe audit integration before claiming audit results. Agent Server has its own `npm audit` path. |
| `run_tests` | Android Local is dependent on a configured `package.json` script or caller-supplied command. | **Partial.** Shared AI tool runs the configured/supplied command through the existing Android command/approval path. | Not universal test discovery or a built-in test runner; the project must provide a runnable command and required runtime. |
| `get_diagnostics`, `lint_project` | Android Local cannot run the Agent Server's general Prettier/Black/ESLint/ruff/tsc pipeline. | **Partial.** Existing `package.json` `typecheck`, `check`, or `lint` scripts can be invoked through the approved Android command path. | Not integrated with a universal project-wide LSP diagnostics pass; if the configured scripts/tools are absent, it reports that nothing ran. |
| `project_health_check` | Android Local implementation computes a basic presence score. | **Limited, explicitly described.** Tool description says it checks only manifest, README, Git folder and test-path presence on Android Local. | It does not establish successful build, passing diagnostics, security, or runtime health. Agent Server performs broader checks. |
| `api_collection`, `inspect_response` | AI tools and Agent Server routes exist, but `/http/collection` and `/http/inspect` are not Android Local native routes. | **Server-only for current Android Local.** Kept separate from Android-local feature claims. | Need a device-owned local API collection/response store and safe native endpoint integration for offline/local use. |

## 3. Source evidence and implementation details

### 3.0 Existing integrations confirmed as connected (not duplicated)

The source review also checked several nearby capabilities to avoid rebuilding features that are already integrated:

- The existing code-index tool family is registered in `08-tools.js` (`codebase_index_status`, `codebase_index_rebuild`, `code_search`, `find_symbol`, `symbol_references`, `related_files`, `project_map`) and is backed by the Android index routes. Phase 24 reuses this index for unused-code candidates instead of introducing a second index.
- `inspect_apk` and `extract_apk` are already registered as AI tools and dispatch to Android-native `/apk/inspect` and `/apk/extract` routes. APK extraction retains its explicit approval gate. These features were not classified as unused.
- Phase 22/23 AI workspace file lifecycle and editor-transaction tooling was retained; Phase 24 adds no duplicate filesystem or editor APIs.

### 3.1 Project Understanding

- AI registry: `codespace-core-3.18.4/src-js/08-tools.js` — `project_understand` registration (line 17).
- Dispatcher: `codespace-core-3.18.4/src-js/09-browser-bridge.js` — handler (around lines 706–724); normalizes `manifests` whether Android returns an array or Agent Server returns an object.
- Permission classification: `codespace-core-3.18.4/src-js/07-meters-approvals.js` — `project_understand` is in `READONLY` (line 515).
- Android route: `app/src/main/java/com/codespace/android/MainActivity.kt` — `/project/understand` and `/project/understand/draft-memory` routes (around lines 4677–4678), backed by `localProjectUnderstand()`.
- Android routing when the selected folder is active: `codespace-core-3.18.4/src-js/03-bridge-client.js` — `CS_LOCAL_FILE_EP` includes `project/understand` and `project/understand/draft-memory` (line 69).
- Agent Server scanner remains available in `codespace-core-3.18.4/agent-server.js`.

### 3.2 Phase 12 Autonomous Repair

- Tool registry: `08-tools.js` — explicit `autonomous_repair` (line 18).
- Tool dispatcher: `09-browser-bridge.js` — Android Local guard and Phase 12 invocation (lines 598–610).
- Existing Phase 12 engine: `30-antigem-phase12-engine.js` invokes `runOpenCodeAntiGemNative(..., { requireBridge: true })` (around line 293).
- Native bridge behavior: `29-antigem-native.js` — strict bridge startup and pre-dispatch failures return without CLI fallback (around lines 161–203 and 398–412).
- Ordinary chat compatibility: `19-activitybar-composer.js` continues to call the standard `runOpenCodeAndroidLocalOnce` route; the regression suite asserts no Phase 12 interception was added to that path.
- `ANTIGEM-PHASE12-IMPLEMENTATION-REPORT.md` now corrects its stale v51.28 composer-routing claim and documents the bridge-only boundary.

### 3.3 Android Local unused-code heuristic

- Native analysis: `MainActivity.kt` — `localIndexUnusedSymbols()` (around lines 1739–1835), reached by `/dev/unused` (around line 1901). The function rejects pre-counter index schemas and rechecks the workspace fingerprint after scanning to avoid reporting candidates from a workspace that changed mid-scan.
- Existing index rebuild: `MainActivity.kt` — `localIndexRebuild()` (around lines 2727–2758). It now records `supportedFileCount`, `unreadableFiles`, and a conservative `complete` flag requiring every supported file to have been read.
- Legacy index safety: a pre-Phase-24 index without unreadable-file/schema counters is rejected until rebuilt (around lines 1744–1750).
- AI dispatcher: `09-browser-bridge.js` (around lines 690–698) distinguishes unavailable/inconclusive scans and calls results “potentially unused declaration candidates.”
- No deletion or workspace mutation is performed by this tool.

### 3.4 Android Local npm package inspection

- AI dispatcher: `09-browser-bridge.js` — `inspect_package` calls `/ext/package/inspect` (around lines 700–704).
- Android routing: `03-bridge-client.js` — `/ext/package/inspect` is a device-owned workspace endpoint in `CS_DEVICE_WORKSPACE_EP` (around line 120).
- Native endpoint: `MainActivity.kt` — `/ext/package/inspect` first requires native approval, then calls `AndroidNodePackageManager.inspectPackage()` (around lines 1903–1909).
- Registry client: `AndroidNodePackageManager.kt` — `fetchMetadata()` accepts only HTTPS `registry.npmjs.org`, uses bounded connect/read timeouts, disables redirects, and limits response bytes (around lines 365–382).
- Inspector: `AndroidNodePackageManager.kt` — `inspectPackage()` returns metadata and heuristic flags, without calling tarball download/install methods (around lines 148–205).

### 3.5 Remaining Android-local partials and unavailable features

- `MainActivity.kt` `localDevEndpoint()` includes explicit unavailable responses for `/dev/format`, limited manifest inventory for `/dev/deps`, and a presence-only `/dev/health` score (around lines 1846–1907).
- `09-browser-bridge.js` has explicit Android Local branches for `run_tests`, `get_diagnostics` and `lint_project` based on existing `package.json` scripts and approved command execution (around lines 612–659).
- `09-browser-bridge.js` reports Android Local formatting as unavailable without file modification (around lines 661–674), and dependency audit as not run (around lines 676–688).
- Agent Server has `/http/collection` and HTTP response inspection implementation, while the native Android dispatcher does not expose corresponding local routes.

## 4. Regression and source validation

| Check | Result |
|---|---:|
| Phase 24 feature-integration tests | **11 / 11 passed** |
| Combined Phase 12 + Phase 13 + Phase 23 + Phase 24 focused suite | **38 / 38 passed** |
| Root `verify-*.cjs` checks | **60 / 60 passed; 0 failed** |
| Termux primary-route verifier | **4 / 4 passed** |
| Termux parity verifier | **31 / 31 passed** |
| JavaScript syntax (`node --check`) for six changed canonical modules | **Passed** |
| Android web bundle builder | **Passed** — 34 manifest modules; desktop and Android bundle sizes reported as 1,162,222 bytes; 35 source assets synchronized |
| Canonical generated bundle vs Android asset bundle | **Byte-identical** |
| Six changed canonical JS modules vs Android source mirrors | **Byte-identical** |
| `unzip -t` on the final Phase 24 archive | **Passed** — no archive errors |

The Phase 24 test file is `codespace-core-3.18.4/tests/phase24-feature-utilization-integration.test.js`. It contains source/VM regression checks for AI-tool registration, dispatcher paths, read-only classification, Android routing, AntiGem bridge-only failure behavior, preservation of ordinary Termux chat fallback, native package inspection boundaries, and generated bundle parity. It does not add user-facing manual test screens or test buttons.

## 5. Not performed / limitations

- No Android Gradle build, Kotlin/Android compilation, APK assembly, ADB install, emulator run, or physical-device validation was performed in this audit.
- No live AntiGem/OpenCode bridge startup, live model call, or end-to-end repair session was executed.
- No live npm registry lookup was initiated as part of validation; package inspection is verified by source and regression checks only.
- No actual selected Android workspace scan or unused-code scan was run against the user's project. `find_unused_code` is explicitly heuristic, bounded and guarded against incomplete indexes.
- The full broad Node test suite was not run in Phase 24; the reported Node coverage is the named focused suites plus root verifiers.
- Existing Android feature parity limitations remain. The parity ledger (`ANDROID-FEATURE-PARITY-3.18.4.md`) documents partial SAF/editor/workspace behavior, browser/CDP scope, Node/Python/PTY, JGit/Termux Git, MCP, extension-host and LSP/DAP integration. This Phase 24 audit does not upgrade those areas to “complete.”

## 6. Recommended next implementation priorities

1. Add an Android-compatible formatter engine or a supported formatter bridge before claiming `format_code` support.
2. Add a supported Android-native dependency audit path or keep audit explicitly unavailable; do not approximate vulnerability results from manifest data.
3. Connect project diagnostics to actual Android-local LSP diagnostics where the server is live, while keeping script-run diagnostics separately labelled.
4. Provide local Android HTTP collection/response inspection only if a real device-owned persistence and permission path is available.
5. Continue feature-by-feature Android parity verification (LSP/DAP, browser/CDP, MCP/extension host and runtime isolation) without treating installed binaries or UI entries as proof of working integration.

---

**Audit disposition:** Phase 24 source integration is complete for the items marked connected above. Android APK/device acceptance remains pending.
