# CodeSpace v51.28 — Forensic Audit Phase 20

**Date:** 2026-12-07  
**Baseline:** `CodeSpace-Android-v51.28-Audit-Phase19.zip`  
**Scope:** Android AI workspace tool reliability, native/SAF workspace listing integrity, destination metadata preflight, and connected agent-server parity.

## Executive summary

Phase 20 addresses workspace-operation correctness for the existing AI agent. It does not add a manual test UI, test screen, user-facing test button, or test endpoint. The changes improve the real file tools used by the AI so incomplete listings and uncertain overwrite targets are not silently misrepresented.

The key fixes are:

1. Android Local and SAF directory listing now expose a bounded 300-entry result with explicit `truncated` and `limit` metadata. A blocked Local directory read fails visibly rather than silently returning a partial/empty-looking result.
2. The shared AI `fsList` helper carries the provider's truncation state into the AI-visible result. Browser File System Access fallback also caps both recursive and non-recursive listings and marks the output incomplete.
3. Invalid workspace-list responses now raise an explicit error instead of being treated as an empty directory.
4. Added a cross-mode `/fs/stat` metadata contract. Android Local/SAF already had the native metadata operation; the connected agent-server now implements the route and returns equivalent file/directory/type/size/timestamps. The server's list route also now has a consistent 300-entry cap for recursive and non-recursive results.
5. AI `write_file` now inspects destination metadata before it decides whether an operation is a create or overwrite. A failed read of an existing binary/large/unreadable file no longer causes it to be presented as a new file. Existing unreadable content is called out in the approval preview, and content-based diff/undo is omitted where the previous contents cannot be safely read.
6. Browser File System Access metadata lookup now recognizes an existing directory when `getFileHandle()` reports `TypeMismatchError`; missing paths remain distinct from permission/bridge errors. Contradictory metadata is rejected before write approval.
7. AI tool descriptions explicitly tell the model how to interpret incomplete listings and unreadable existing-file overwrites.

## Root causes

### Incomplete directory listings looked complete

Native listing code returned only `entries`, although results were capped. The shared client also discarded `truncated` information. In some fallback/error cases, an invalid provider response could be normalized to an empty array. An AI agent could therefore conclude that a path or file did not exist when the provider had only returned a partial listing or an invalid response.

### Existing unreadable files could be described as new files

The `write_file` bridge previously treated any `fsRead()` error as `exists = false`. Android deliberately refuses text reads of binary files and files over the text-read size limit. As a result, an existing destination could be described to the user as a new-file create in the approval preview.

### Metadata parity was incomplete across workspace modes

The Android native adapter had `/fs/stat`, but the connected agent-server lacked the route. Once the write path relies on metadata preflight, the remote/connected workspace route also needs the same metadata contract.

## Source changes

### `app/src/main/java/com/codespace/android/MainActivity.kt`

- `localFsList()` now returns `entries`, `truncated`, and `limit`.
- It stops after the 300-entry bound and marks truncation only when additional entries are encountered.
- If Android cannot enumerate a Local directory (`listFiles() == null`), it throws a clear error instead of silently hiding the unreadable subtree.
- `safFsList()` follows the same bounded response contract and marks missing SAF display names as incomplete.

### `codespace-core-3.18.4/src-js/07-meters-approvals.js`

- Added `fsStat()` for native/connected and browser File System Access workspaces.
- Missing-path responses are normalized to `exists: false`; permission or bridge failures propagate.
- Handles File System Access `TypeMismatchError` when the target is a directory rather than a file.
- `fsList()` preserves provider truncation, emits an AI-visible incomplete-listing marker, caps both fallback modes at 300, and rejects malformed provider responses.

### `codespace-core-3.18.4/src-js/09-browser-bridge.js`

- `write_file` performs metadata preflight before reading or seeking approval.
- Rejects unverified, contradictory, non-file, and directory destinations before any write.
- A read failure on an existing file becomes an explicit warning, not a create decision.
- When previous contents cannot be read, content diff and content-based undo are not fabricated.

### `codespace-core-3.18.4/src-js/08-tools.js`

- Updated `list_files` and `write_file` descriptions with the operational requirements the AI agent must follow.

### `codespace-core-3.18.4/agent-server.js`

- Added `/fs/stat` with the same `exists`, `isFile`, `isDirectory`, `type`, `size`, `mtime`, and `ctime` metadata contract.
- ENOENT is represented as a missing path; permission and other I/O failures are not silently reclassified as missing.
- Recursive and non-recursive `fsList` paths both return bounded entries with `truncated` and `limit` metadata.

### Regression source

Added `codespace-core-3.18.4/tests/phase20-ai-workspace-tool-reliability.test.js` with 12 targeted regression checks. These are source-level regression tests only; no manual test feature was added to the Android app.

## Independent second review

A fresh extraction of the Phase 19 ZIP was compared with the Phase 20 working tree. Only the expected implementation files, generated bundle mirrors, and the new Phase 20 regression file differ.

The second review found and corrected three edge cases before packaging:

1. Existing browser-workspace directories can cause `getFileHandle()` to throw `TypeMismatchError`; the metadata lookup now proceeds to the directory probe.
2. Invalid `/fs/list` responses must not appear as empty workspaces; they now fail visibly.
3. Contradictory destination metadata (for example `exists: false` alongside `isDirectory: true`) is rejected before approval or writing.

Permission checks and approval flow were preserved. No workspace writes are performed during metadata preflight.

## Verification results

| Verification | Result |
|---|---:|
| Phase 20 focused tests | **12/12 pass** |
| Cross-phase workspace/task/native regression selection | **152/152 pass** |
| Root `verify-*.cjs` scripts | **60/60 pass** |
| JavaScript syntax checks (modified JS, agent-server, generated bundle, test) | **Pass** |
| Generated desktop/Android app bundle parity | **Pass** |
| Canonical JS module copies in Android assets | **34/34 identical** |
| ZIP integrity (`unzip -t`) | **Pass** |

The 152-test selection included Phase 17 task cancellation, Phase 18 task admission, Phase 19 task persistence, Phase 26 native permission/workspace transaction coverage, Android bridge routing/security, LSP workspace edit integration, checkpoint/write integration, workspace initialization, workspace explorer cache, and Phase 20 AI workspace reliability.

## Changed paths

- `app/src/main/java/com/codespace/android/MainActivity.kt`
- `app/src/main/assets/codespace-web/js/07-meters-approvals.js`
- `app/src/main/assets/codespace-web/js/08-tools.js`
- `app/src/main/assets/codespace-web/js/09-browser-bridge.js`
- `app/src/main/assets/codespace-web/js/app.js`
- `codespace-core-3.18.4/agent-server.js`
- `codespace-core-3.18.4/js/app.js`
- `codespace-core-3.18.4/src-js/07-meters-approvals.js`
- `codespace-core-3.18.4/src-js/08-tools.js`
- `codespace-core-3.18.4/src-js/09-browser-bridge.js`
- `codespace-core-3.18.4/tests/phase20-ai-workspace-tool-reliability.test.js`

## Limitations / not verified

- No Android SDK/Gradle/ADB toolchain is available in this environment. Full Android Kotlin compilation, Gradle build, APK/AAB generation, installation, and real-device validation were not performed.
- Android Local and SAF behavior is source-reviewed and covered by host-side regression checks; it was not exercised against an actual Android filesystem or document provider in this session.
- Browser File System Access behavior is covered by a focused mock-backed regression for directory metadata semantics, not by a live browser permission grant.
- No claim of production readiness is made on the basis of source tests alone.

## Outcome

Phase 20 improves the existing AI-operated workspace capabilities: the AI can distinguish incomplete listings from complete ones, inspect destination metadata consistently across supported workspace modes, and avoid presenting an unreadable existing file as a new-file creation. No manual test UI, button, or endpoint was added.
