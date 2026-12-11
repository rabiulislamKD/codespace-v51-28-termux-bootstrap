# CodeSpace v51.28 — Forensic Audit Phase 17

**Date:** 2026-12-07  
**Baseline:** `CodeSpace-Android-v51.28-Audit-Phase15.zip`  
**Phase 16 handling:** The optional AI-run smoke-test framework from Phase 16 was deliberately excluded. This phase starts from Phase 15 and adds no diagnostic screen, smoke-test endpoint, or test-runner feature.  
**Scope:** Android Local background-task cancellation, completion/finalization ordering, SAF workspace synchronization, and AI-facing cancellation status.

## Executive result

Phase 17 fixes a task-lifecycle race in the Android Local adapter. Previously, `/task/cancel` immediately wrote `status=cancelled` and removed the process registration even though the worker could still be running. A second task could therefore start while the first task was still stopping, while a web-crawl request was returning, or while SAF workspace export was still in progress.

The worker now owns the final task state. A task remains `running` until its execution, process teardown, any required SAF export, and final persistence have completed. This preserves the existing single-task rule through the full lifecycle.

## Root causes

1. **Premature cancellation state:** the cancel route marked the task terminal before its worker had observed the cancellation token or exited. `localTaskCreate` only blocks a new task when a task is still `running`, so the early status change opened a concurrency window.
2. **Completion before SAF export:** successful work wrote `done` before `finishExecutionWorkspace()` ran. Another task could begin and import/export the same SAF workspace while the previous task was still synchronizing it.
3. **Lost lifecycle registration:** process/cancellation map entries were removed at the start of `finally`, before workspace export and final persistence had finished.
4. **Cancellation/completion race:** the final success transition and a concurrent cancel request were not serialized, so a late cancellation could be acknowledged after execution had effectively completed.
5. **Unprotected SAF finalizer:** an exception from `finishExecutionWorkspace()` could escape the task finalizer before final metadata was saved and worker registrations were removed.

## Changes

### Android task state machine

- `localTaskCancel()` now sets `cancellationRequested=true`, leaves the task `running`, disables repeated cancel controls, and updates progress to `stopping task…`.
- Repeated cancellation requests are idempotent.
- The worker records a pending terminal state (`done`, `error`, or `cancelled`) and keeps the externally visible status `running` during finalization.
- Successful execution sets an internal `executionFinished` marker; the task remains `running` during SAF export so another task cannot start early.
- The final `status`, retryability, end timestamp, and terminal progress message are published only after finalization has completed.
- Cancellation and execution-completion transitions are serialized on the same task object. A cancel request accepted first wins; a completed/finalizing task cannot be falsely reported as cancellable.

### Process and worker cleanup

- The cancel route destroys the direct shell process, waits up to 800 ms, then force-destroys and waits up to another 1,200 ms when required.
- The worker performs a second bounded direct-process cleanup on exception paths in case an error occurs while its shell is still alive.
- Worker process/cancellation registrations are retained until SAF synchronization and final persistence have completed, then removed in a nested `finally` block.
- Worker interrupt state is restored only after finalization, so an interrupted process wait does not prematurely interfere with SAF export.

### SAF failure handling

- SAF export exceptions are converted into a bounded `workspaceSync` failure result and a `syncWarning`; they no longer bypass normal task-state publication and worker-registration cleanup.
- A failed SAF export is not silently represented as successful synchronization.

### AI-facing status

- The `task_cancel` tool now distinguishes an accepted cancellation request, a task already in finalization, and a task that is no longer cancellable.
- Tool metadata no longer claims that cancellation has completed before the worker reports its final state.
- The task action label is now `Task cancellation`, rather than the inaccurate `Cancelled task` label.
- Canonical `src-js` fragments were rebuilt into `js/app.js`; Android asset mirrors were updated and byte-parity checked.

## Second review

- Verified the single-running-task guard remains effective while the worker is stopping or synchronizing SAF.
- Verified success and cancellation/failure transitions are serialized against the cancel endpoint.
- Verified a request received after `executionFinished` returns `finalizing=true` and `cancellationAccepted=false`.
- Verified process and cancellation registrations are removed only after workspace export and final persistence.
- Verified the SAF export exception path still reaches registration cleanup.
- Verified canonical JS modules, generated `js/app.js`, and Android asset mirrors are byte-identical.
- Confirmed that no Phase 16 smoke-test endpoint or standalone smoke-test UI was carried into this baseline.

## Verification

- Focused Android/security/runtime and source-integration regression set: **95 passed, 0 failed, 0 skipped**.
- Root `verify-*.cjs` scripts: **60 passed, 0 failed**.
- `verify-android-local-api.cjs`: **30/30 checks passed** (included in the root verifier set).
- Browser bundle/module synchronization tests passed.
- `node --check` passed for the modified JS source fragments and rebuilt bundle.
- `tools/build-web.cjs` rebuilt the canonical browser bundle successfully.
- ZIP and source asset parity are checked separately before delivery.

## Remaining validation and limitations

- No Gradle/Android SDK build, Kotlin Android application compile, APK/AAB packaging, emulator run, or physical-device test was performed. A standalone `kotlinc` attempt did not complete within the execution window and is not counted as a successful compile.
- Web-crawl cancellation remains cooperative while an HTTP request is in flight. The existing crawler uses a 10-second connect timeout and 15-second read timeout; the task remains `running` until the request returns and the worker processes the cancellation. This avoids overlapping work but does not guarantee instant cancellation.
- This phase terminates and waits for the directly spawned shell `Process`; it does not add an independently verified OS process-group/descendant-kill mechanism for arbitrary grandchildren spawned by a command. That remains a production hardening item.
- No claim of production readiness or device-level runtime validation is made.

## Changed files

- Modified: `app/src/main/java/com/codespace/android/MainActivity.kt`
- Modified canonical JS: `codespace-core-3.18.4/src-js/06-chat-render.js`
- Modified canonical JS: `codespace-core-3.18.4/src-js/08-tools.js`
- Modified canonical JS: `codespace-core-3.18.4/src-js/09-browser-bridge.js`
- Rebuilt: `codespace-core-3.18.4/js/app.js`
- Updated Android asset mirrors: `app/src/main/assets/codespace-web/js/06-chat-render.js`
- Updated Android asset mirrors: `app/src/main/assets/codespace-web/js/08-tools.js`
- Updated Android asset mirrors: `app/src/main/assets/codespace-web/js/09-browser-bridge.js`
- Updated Android asset mirror: `app/src/main/assets/codespace-web/js/app.js`
- Modified: `codespace-core-3.18.4/tests/android-local-adapter.test.js`
- Added: `codespace-core-3.18.4/tests/phase17-android-task-cancellation.test.js`
- Modified: `verify-android-local-api.cjs`

No native binary, dependency pin, Gradle file, CMake file, or unrelated feature was changed. No files were deleted.
