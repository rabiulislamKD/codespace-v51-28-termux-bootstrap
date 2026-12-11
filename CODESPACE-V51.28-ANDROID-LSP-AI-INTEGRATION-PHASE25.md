# CodeSpace v51.28 — Phase 25 Android LSP AI Diagnostics Integration

**Baseline:** `CodeSpace-Android-v51.28-Audit-Phase24.zip`  
**Phase:** 25  
**Scope:** Connect the existing Android Language Server Protocol diagnostics cache to the AI tool interface. No manual test UI, test buttons, or test endpoints were added.

## Summary

The Android app already had an LSP host and native diagnostics endpoint. `AndroidLanguageServerHost` stores `textDocument/publishDiagnostics` notifications and exposes them through `/lsp/diagnostics`; `MainActivity.localApiCall()` also exposes `/lsp/list`, `/lsp/status`, and the diagnostics route. The missing integration was an AI-callable tool.

Phase 25 adds the read-only `lsp_diagnostics` developer tool and connects it to those existing native endpoints.

## Changes

1. **AI tool registration**
   - Added `lsp_diagnostics` to `DEV_TOOLS`.
   - Added it to the optional developer tool group so diagnostic-related requests can expose it.
   - Added it to the `READONLY` tool set.

2. **Native LSP integration**
   - The handler reads `/info` to identify the active workspace root.
   - It refuses to read LSP results for SAF workspaces because the existing Android language-server start path explicitly does not support SAF.
   - It reads `/lsp/list`, selects only running sessions whose `cwd` exactly matches the current workspace root, and optionally filters by `session_id`.
   - It calls `/lsp/diagnostics` for those sessions, optionally filtering by document `uri`.
   - It formats LSP severity, URI, one-based line/column, message and source for the AI agent.

3. **Safety and bounded output**
   - The tool never starts or stops a language server.
   - It does not open, edit, or save files and does not execute commands.
   - Session ID input is limited to 128 characters; URI input is limited to 2,048 characters.
   - At most 8 matching sessions are queried; at most 200 diagnostics per published document are rendered; total rendered rows are capped at 500; messages and sources are length-bounded.
   - An empty diagnostics cache is explicitly reported as “not proof that the project is error-free” instead of returning a false clean status.
   - Session working directories are checked against the current workspace to avoid showing stale diagnostics from a previously selected workspace.

4. **Routing**
   - Reused the existing `CS_LOCAL_FILE_EP` route, which already sends `/lsp/*` and `/info` to the Android native adapter when a device workspace is selected.
   - No duplicate LSP routing rule or new native endpoint was added.
   - Generated browser bundle and Android asset mirrors were rebuilt from the canonical source modules.

## Existing limitation retained

`MainActivity.localLanguageServerStart()` rejects SAF workspaces with an explicit unsupported-operation response. Phase 25 does not pretend to add SAF LSP support. `lsp_diagnostics` reports that limitation and does not read app-private LSP sessions while a SAF workspace is active.

The tool reads diagnostics already published by running LSP sessions. It does not force a server to start or force diagnostics to be generated. A language server must already be running and have published diagnostics for documents.

## Source evidence

- `app/src/main/java/com/codespace/android/MainActivity.kt`
  - Native routes: `/lsp/list`, `/lsp/status`, `/lsp/diagnostics`.
  - `localLanguageServerStart()` explicitly rejects SAF workspaces.
- `app/src/main/java/com/codespace/android/AndroidLanguageServerHost.kt`
  - `enqueue()` caches `textDocument/publishDiagnostics`.
  - `diagnostics()` returns the cached document diagnostics.
  - `status()` reports the session working directory and running state.
- `codespace-core-3.18.4/src-js/03-bridge-client.js`
  - Existing `CS_LOCAL_FILE_EP` already covers `/info` and `/lsp/*`; Phase 25 reuses it.
- `codespace-core-3.18.4/src-js/08-tools.js`
  - New `lsp_diagnostics` tool definition and developer-group exposure.
- `codespace-core-3.18.4/src-js/09-browser-bridge.js`
  - Read-only dispatcher and bounded diagnostics formatting.
- `codespace-core-3.18.4/src-js/07-meters-approvals.js`
  - `lsp_diagnostics` classified as read-only.

## Verification

| Check | Result |
|---|---:|
| Phase 20–25 focused regression tests | 51/51 passed |
| Phase 25-specific source regression tests | 6/6 passed |
| Root `verify-*.cjs` scripts | 60/60 passed |
| `node --check` on changed JavaScript modules | Passed |
| Browser bundle build from 34 manifest modules | Passed |
| Canonical / Android generated asset parity | Passed |
| ZIP integrity | Checked after packaging |

The focused tests include the Phase 20–24 regression suites to check for regressions in the earlier workspace and AI-tool integrations.

## Not performed

- Android Gradle/Kotlin compilation
- APK build or installation
- Emulator or physical-device validation
- Live language-server process execution and live `publishDiagnostics` round-trip

This is source-level integration and regression verification, not APK/device validation.
