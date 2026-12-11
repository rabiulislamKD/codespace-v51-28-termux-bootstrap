# CodeSpace v51.28 — Forensic Audit Phase 18

**Date:** 2026-12-07  
**Baseline:** `CodeSpace-Android-v51.28-Audit-Phase17.zip`  
**Scope:** Android Local background-task admission concurrency, task reservation persistence failure, executor rejection recovery, and regression-baseline accuracy.

## Executive result

Phase 18 closes a concurrency gap left after Phase 17. Phase 17 correctly kept a running task active through cancellation, process teardown, and SAF workspace finalization, but the admission check and registration of a new task were not atomic. Two concurrent requests could both observe an empty running-task slot before either registered its task.

A dedicated admission lock now serializes the final capacity check and task reservation. Only one concurrent request can register the single allowed running task. Workspace preparation and interactive approval remain outside the lock so the lock is not held while waiting for user interaction.

## Root causes and changes

1. **Non-atomic single-task admission**
   - The initial running-task check occurred before workspace preparation and approval.
   - Two concurrent requests could both pass that early check.
   - Added `localTaskAdmissionLock`; the task capacity is rechecked while holding it, immediately before registration.
   - Task metadata, cancellation token, and persistence reservation are created in that same critical section.
   - The existing early check remains as a fast rejection, but is no longer relied upon for correctness.

2. **Persistence failure during reservation**
   - If `localTaskSave()` failed after in-memory registration, the task could remain in the in-memory running slot without a worker.
   - Reservation now rolls back the in-memory task and cancellation-token entries when the initial save throws.

3. **Executor rejection after reservation**
   - If the executor rejects a newly admitted task (for example, during shutdown), the task could otherwise remain `running` without a worker.
   - The rejection path now records a terminal `error`, disables cancellation/retry, records an end time and failure progress, removes the cancellation registration, persists the terminal state, and returns an explicit executor-unavailable error.

4. **Stale regression allow-list**
   - The existing Phase 26 UI/hash regression test did not list the intentional Phase 17 `06-chat-render.js` wording update as an allowed change.
   - Updated its intentional-change allow-list for the canonical source and Android mirror, and documented why. No UI implementation or generated bundle changed in Phase 18.

## Independent second review

- Confirmed the authoritative capacity check is inside the same lock as task registration.
- Confirmed workspace preparation and `requestLocalApproval()` execute before entering the lock.
- Confirmed the cancellation token and task object are registered together.
- Confirmed persistence failure removes the in-memory reservation.
- Confirmed executor rejection cannot leave the in-memory task marked `running`; it publishes an error and releases cancellation registration.
- Confirmed the worker is scheduled only after successful registration and persistence.
- Confirmed Phase 17 cancellation/finalization behavior remains covered by its existing regression tests.
- Reviewed the new lock scope: it covers only the final recheck/reservation/save, not task execution or the approval UI.

## Verification

- Focused cross-phase regression selection: **137 passed, 0 failed, 0 skipped**.
  - Includes Phase 5, 8–15, 17, 18, and Phase 26 security/workspace regression tests.
- Root `verify-*.cjs` scripts: **60 passed, 0 failed**.
- New Phase 18 admission tests: **7 passed**.
- Phase 17 task cancellation tests: **13 passed**.
- Updated Phase 26 native permission/regression test file: **67 passed**.
- `node --check` passed for both changed test files.
- ZIP integrity verification passed.

## Validation limits

- No Android SDK/Gradle build, Kotlin Android application compile, APK/AAB build, emulator test, or physical-device test was performed in this environment.
- The new tests verify source contracts and ordering; they do not simulate actual simultaneous Android HTTP requests on a device.
- `localTaskSave()` still uses the existing file-write implementation; this phase rolls back in-memory admission if the initial save throws but does not redesign task-file durability or atomic replacement.
- This phase does not add descendant process-group termination or interrupt an in-flight crawler HTTP read. Those are separate hardening areas and remain unresolved.
- No production readiness or device-level validation claim is made.

## Changed files

- Modified: `app/src/main/java/com/codespace/android/MainActivity.kt`
- Added: `codespace-core-3.18.4/tests/phase18-android-task-admission.test.js`
- Modified: `codespace-core-3.18.4/tests/antigem-phase26-native-permission.test.js` (intentional Phase 17 source change allow-list correction)
- Added: `CODESPACE-V51.28-FORENSIC-AUDIT-PHASE18.md`

No JS runtime, generated web bundle, native binary, dependency pin, Gradle file, CMake file, or unrelated feature was changed. No files were deleted.
