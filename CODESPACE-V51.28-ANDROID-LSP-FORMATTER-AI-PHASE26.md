# CodeSpace v51.28 — Phase 26 Android LSP Formatter AI Integration

**Baseline:** `CodeSpace-Android-v51.28-Audit-Phase25.zip`  
**Scope:** Android Local runtime only; no desktop-only changes.  
**Change type:** Existing AI tool integration; no new formatter package or runtime engine.

## Executive summary

Phase 25 exposed real Android LSP diagnostics to the AI agent. Phase 26 closes the related formatter integration gap: Android already had a native `/lsp/formatting` route, and the LSP client already advertised the `textDocument/formatting` capability. However, the AI `format_code` handler still sent Android Local requests to the `/dev/format` stub and therefore could not use the language server already configured for the selected workspace.

Phase 26 connects Android Local `format_code` to that existing LSP formatting provider. It deliberately does **not** add Prettier, Black, another formatter executable, a package download, or a manual test screen.

## Source findings and implementation

### 1. Reuse the existing LSP formatter

Source inspection found the existing native route in `app/src/main/java/com/codespace/android/MainActivity.kt` (`/lsp/formatting`) and the advertised formatting capability in `AndroidLanguageServerHost.kt`. The Android editor already had a user-facing LSP formatting path. The AI tool was the disconnected caller.

The new `androidLspFormatWorkspaceFile()` helper in `codespace-core-3.18.4/src-js/24-vscode-marketplace.js` now:

- accepts one safe project-relative file path;
- requests fresh Android `/info` data rather than trusting a potentially remote/cached workspace root;
- rejects SAF and non-Android/non-filesystem workspaces before an LSP formatting request;
- checks editor dirty/stale state and re-reads the saved file;
- applies a 1 MB source limit;
- resolves the language using the existing Android LSP language map;
- uses the existing configured LSP session lifecycle and requires its working directory to match the active Android workspace;
- checks that the native session is running and initialized for the same workspace;
- synchronizes the document text before requesting `textDocument/formatting`;
- limits the response to 500 text edits and waits at most 10 seconds for the response;
- treats both an empty edit list and the protocol-valid `null` response as a no-op;
- rejects malformed responses without changing the file; and
- closes a headless document opened only for this operation, retaining ownership state if close is not confirmed.

### 2. Preserve CodeSpace transaction safeguards

The returned LSP `TextEdit[]` is not written directly. It is normalized through the existing `CodeSpaceLspWorkspaceEdits` engine and applied through the existing `androidLspApplyWorkspaceEdit()` path.

That existing path re-reads the target, compares expected source content, protects dirty/stale editor buffers, displays the affected-file/diff preview, obtains confirmation, and submits the native `/fs/editbatch` transaction. Native transaction verification and rollback behaviour remain in place. After commit, the LSP document is synchronized with `didChange`; if synchronization is not confirmed, the tool reports a warning rather than claiming the server is synchronized.

The AI `format_code` handler additionally requires explicit formatting approval and acquires/releases the existing per-file editor workspace lease. Formatting therefore remains a write operation, not a read-only tool.

### 3. AI tool contract

The existing `format_code` tool now documents Android Local arguments:

- `path`: required, one project-relative file;
- `tab_size`: optional integer from 1 to 8;
- `insert_spaces`: optional boolean; and
- `tool`: `auto` or `lsp` on Android Local.

Android Local explicitly refuses a request for `prettier` or `black`; it does not pretend those executables are installed. The Agent Server formatting route is retained separately and is not part of this Android integration change.

## Limits and known behaviour

- Formatting works only for file extensions recognized by the existing Android LSP language mapping and for a configured language server that implements `textDocument/formatting`.
- No LSP provider or an unsupported language produces an explicit failure; no formatter is silently downloaded or substituted.
- The current Android LSP host does not support SAF workspaces; Phase 26 explicitly rejects SAF.
- Formatting is one file per AI tool invocation.
- The helper caps source files at 1 MB, returned edits at 500, and the formatting response wait at 10 seconds.
- This is a source-level integration. It has not been validated against a live device LSP process in this phase.

## Files changed

Canonical JavaScript sources:

- `codespace-core-3.18.4/src-js/08-tools.js`
- `codespace-core-3.18.4/src-js/09-browser-bridge.js`
- `codespace-core-3.18.4/src-js/24-vscode-marketplace.js`

Generated/synchronized Android and browser bundle outputs:

- `codespace-core-3.18.4/js/app.js`
- `app/src/main/assets/codespace-web/js/app.js`
- `app/src/main/assets/codespace-web/js/08-tools.js`
- `app/src/main/assets/codespace-web/js/09-browser-bridge.js`
- `app/src/main/assets/codespace-web/js/24-vscode-marketplace.js`

New regression coverage:

- `codespace-core-3.18.4/tests/phase26-android-lsp-formatting-ai.test.js`

No Kotlin source or native endpoint was changed: Phase 26 reuses the existing Android LSP formatting and filesystem transaction APIs.

## Verification results

| Verification | Result |
|---|---:|
| Phase 26 focused formatter integration tests | 14/14 passed |
| Combined Phase 20, 25, 26 and LSP workspace-edit regression tests | 67/67 passed |
| Root `verify-*.cjs` scripts | 60/60 passed |
| Dedicated Android LSP workspace-edit verifier | 28/28 passed |
| Android terminal source/vendor verifier | 29 passed, 0 failed, 1 informational |
| JavaScript source and generated bundle syntax checks | Passed |
| Canonical browser bundle vs Android asset bundle byte comparison | Identical |
| Android bundle generation | 34 manifest modules built; 35 source assets synchronized |
| ZIP archive integrity | Checked after packaging |

The focused helper tests include the success path, protocol `null` no-op, SAF rejection before LSP contact, dirty-editor refusal, wrong-workspace session refusal, and warning propagation when the filesystem transaction succeeds but LSP resynchronization fails.

## Validation not performed

This phase did **not** run an Android Gradle build, Kotlin compilation, APK packaging, emulator test, physical-device test, or live configured language-server formatting session. The results above are source-level, JavaScript regression, bundle, and repository verifier checks only.

## Conclusion

Android Local `format_code` is now connected to the formatter functionality already present in the app. The integration avoids a duplicate formatter dependency and sends all resulting edits through the existing preview, approval, editor synchronization, expected-content and native transaction protections. Support remains conditional on an installed/configured Android LSP provider for the selected language.
