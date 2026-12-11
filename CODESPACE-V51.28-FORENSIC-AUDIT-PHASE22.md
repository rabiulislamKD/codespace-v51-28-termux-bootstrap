# CodeSpace v51.28 — Phase 22 Forensic Audit

**Baseline:** `CodeSpace-Android-v51.28-Audit-Phase21.zip`  
**Scope:** Android AI workspace file lifecycle, editor-buffer integrity, and cross-runtime mutation consistency.  
**Policy:** No user-facing manual test screens, buttons, or test endpoints were added. The work extends actual AI agent file operations and their workspace safety contracts.

## Executive summary

Phase 22 adds explicit AI-operable file lifecycle operations and protects open editor buffers while those operations run. The same operation contract is carried through Android Local, SAF/UWB, and the connected agent-server. Mutations are no-overwrite by default, destructive operations retain approval, and successful mutations synchronize clean editor tabs only after the underlying file operation succeeds.

A second review found an additional race: a file could change on disk while the user was responding to an approval or while a checkpoint was being created. Rename and delete now compare the target's initial and final metadata version (size, modification time, and change time when both are supplied) and abort when it changed or required version metadata is unavailable. Directory creation also repeats editor and destination checks after the asynchronous approval/checkpoint interval.

## Findings and changes

### 1. AI agent file lifecycle tools

Added the following tool definitions in `codespace-core-3.18.4/src-js/08-tools.js`:

- `editor_state`: reports open editor paths and dirty/stale/read-error state without exposing buffer contents.
- `create_file`: exclusive, no-overwrite file creation; parent must already exist.
- `create_directory`: non-recursive directory creation; parent must already exist and destination must be absent.
- `rename_file`: regular-file-only rename/move; refuses an existing destination.
- `delete_file`: regular-file-only delete and retains configured destructive approval.

The agent system instruction directs the AI to inspect editor state before workspace mutations, preserve dirty/stale buffers, and use the explicit lifecycle tools instead of shell commands for ordinary file operations.

### 2. Editor buffer protection and synchronization

`codespace-core-3.18.4/src-js/15-editor.js` now provides normalized path matching, exact/folder mutation guards, editor state snapshots, and post-success editor synchronization. Dirty or stale buffers block conflicting file lifecycle operations. Successful workspace writes/moves/deletes close only affected clean tabs and notify the LSP document lifecycle as appropriate.

`read_file` continues to expose saved disk content, but explicitly warns when the editor has a dirty or stale buffer. A warning response is not opened as literal editor content. Clean editor buffers are refreshed/closed after successful AI writes so they do not continue to display stale contents.

### 3. Native Android and SAF/UWB behavior

`MainActivity.kt` adds an exclusive file-create route with a 1 MB UTF-8 limit, safe relative path handling, Git-internal path protection, parent/destination checks, Android user approval, synced local writes, and post-write verification. SAF creation rechecks the absent destination after approval, confirms the provider returned the sole exact-name child, verifies bytes, and removes only the file created by the failed operation.

Directory creation is non-recursive and exclusive. AI delete/rename requests are file-only and reject directories/symlinks where supported. Local rename uses `Files.move` without `REPLACE_EXISTING`; SAF rename rechecks the destination after approval.

`UWBFileOperations.kt` now requires interactive native approval for AI file/folder creation and destructive operations, rechecks names after approval, verifies created file identity/size, and enforces file-only no-overwrite semantics. `03-bridge-client.js` maps the HTTP rename argument `path` to the UWB native RPC's expected `from` field while preserving `fileOnly`.

### 4. Connected agent-server behavior

`agent-server.js` adds `/fs/create` using OS-level `open(..., 'wx')`, writes and syncs the contents, verifies the created inode and byte count, and removes only its own created inode on failure. Folder creation is non-recursive. AI rename is file-only and no-overwrite; it copies with exclusive destination creation, verifies hashes and source identity, then removes the original. AI delete refuses directories and symbolic links.

### 5. Browser File System Access limitation

The browser File System Access backend has no portable exclusive file-create primitive equivalent to `O_EXCL`. The AI `create_file` operation therefore fails closed on a standalone browser File System Access backend rather than risking truncation of a file created by another actor between preflight and write. Android native workspace and connected agent-server paths use their exclusive native routes. Browser file rename also fails safely when the provider does not support `FileSystemFileHandle.move`.

## Files changed

- `app/src/main/assets/codespace-web/js/03-bridge-client.js`
- `app/src/main/assets/codespace-web/js/07-meters-approvals.js`
- `app/src/main/assets/codespace-web/js/08-tools.js`
- `app/src/main/assets/codespace-web/js/09-browser-bridge.js`
- `app/src/main/assets/codespace-web/js/15-editor.js`
- `app/src/main/assets/codespace-web/js/app.js`
- `app/src/main/java/com/codespace/android/MainActivity.kt`
- `app/src/main/java/com/codespace/android/UWBFileOperations.kt`
- `codespace-core-3.18.4/agent-server.js`
- `codespace-core-3.18.4/js/app.js`
- `codespace-core-3.18.4/src-js/03-bridge-client.js`
- `codespace-core-3.18.4/src-js/07-meters-approvals.js`
- `codespace-core-3.18.4/src-js/08-tools.js`
- `codespace-core-3.18.4/src-js/09-browser-bridge.js`
- `codespace-core-3.18.4/src-js/15-editor.js`
- `codespace-core-3.18.4/tests/phase20-ai-workspace-tool-reliability.test.js` (Phase 20 assertion updated for explicit lifecycle tools)
- `codespace-core-3.18.4/tests/phase22-ai-file-lifecycle-editor-sync.test.js` (new source regression coverage)

No files were deleted. No dependency versions or native ELF binaries were changed.

## Verification performed

| Check | Result |
|---|---:|
| Phase 17–22 cross-phase regression selection | **64/64 passed** |
| Android native bridge / SAF / LSP / checkpoint / explorer integration selection | **53/53 passed** |
| Root `verify-*.cjs` scripts | **60/60 passed** |
| Phase 22 focused regression tests | **11/11 passed** |
| Changed JavaScript module and test `node --check` | **Passed** |
| Web bundle rebuild | **Passed**, `js/app.js` = 1,168,111 bytes |
| Canonical source fragment ↔ Android asset mirror parity (5 fragments) | **Passed** |
| Generated bundle ↔ Android asset mirror parity | **Passed** |
| Connected agent-server create/rename/delete/mkdir behavior | **Executed in temporary workspace by Node regression tests** |
| ZIP archive integrity | To be checked on final artifact |

## Not performed / limitations

- No Android SDK or `ANDROID_HOME` was available.
- No Gradle executable or wrapper was available in this environment.
- No ADB executable was available.
- Therefore no full Android/Kotlin app compilation, Gradle build, APK/AAB build, installation, SAF provider/device test, or physical/emulator execution was performed.
- Kotlin changes received source-level and cross-module regression inspection; these results are not a substitute for Android compilation or device validation.
- File version checks use size and modification time, and compare change time when the backend provides it. Providers with coarse or unreliable timestamps may not expose every same-size/same-timestamp rewrite; native exclusive/no-overwrite operations still protect destination integrity.

## Production assessment

Phase 22 improves AI-driven file lifecycle operations and editor data integrity, but does not establish full production readiness. Android build and runtime/device validation remain outstanding.
