# CodeSpace v51.28 — Forensic Audit Phase 19

**Date:** 2026-12-07  
**Baseline:** `CodeSpace-Android-v51.28-Audit-Phase18.zip`  
**Scope:** Android Local task-history durability, process-death recovery, and AI-visible task diagnostics.  
**Policy:** No manual test UI, user-facing test button, or test-only endpoint was added. This phase improves the real task feature and exposes its operational state through the existing AI `task_list` interface.

## Executive summary

Phase 19 hardens Android Local background-task persistence. The previous implementation directly overwrote `tasks/tasks.json` and silently swallowed parse/load errors. A failed save could therefore leave a torn history file, while unreadable history could appear to the AI as an empty task list. A process restart also converted active tasks to errors without sufficiently structured recovery evidence.

The implementation now uses Android `AtomicFile` for transactional writes, flushes and syncs the file descriptor before commit, applies bounded serialization/read limits, preserves unreadable histories before recovery, and converts stale `running`/`pending` tasks into explicit interrupted records. The existing AI `task_list` response now reports persistence health, recovery counts, truncation, warnings, write errors, and preserved quarantine files.

## Findings and changes

### 1. Non-atomic task-history overwrite

**Before:** `localTaskSave()` wrote directly to the target file. A process interruption during write could leave incomplete JSON.

**Change:**
- Added `android.util.AtomicFile` around the existing app-private `tasks/tasks.json` path.
- Writes use `startWrite()` → `write()` → `flush()` → `fd.sync()` → `finishWrite()`.
- Failed writes call `failWrite()` and publish a `write_error` persistence state.
- Reads use `AtomicFile.openRead()` and are capped at 2 MB.
- The persisted format adds `schemaVersion: 2` and `historyTruncated`; the previous `{"tasks":[...]}` shape remains readable.

### 2. Oversized records and histories

**Before:** A fixed 2 MB file-load ceiling could cause a large but otherwise valid task history to be ignored. A single large command result could also dominate the history file.

**Change:**
- Retains at most 50 newest task records.
- Caps each persisted record at 32 KB and the complete payload at 1.8 MB.
- Truncates large command output with `outputTruncated` and `outputOriginalChars` metadata.
- Omits overlarge result/workspace-sync data with explicit omission flags.
- Compacts task parameters where safe; over-budget records are omitted and `historyTruncated` is reported.

### 3. Silent corruption handling and data preservation

**Before:** JSON parsing/load errors were swallowed, so the AI could mistake an unreadable history for a genuinely empty task list.

**Change:**
- Malformed history is moved to a same-directory `tasks.corrupt-<timestamp>-<suffix>.json` file before a new history is written.
- Invalid individual rows are counted; the original history is preserved before those rows are skipped and the repaired history is persisted.
- If the original cannot be preserved, persistence enters `corrupt` and saves are refused rather than overwriting potentially recoverable data.
- AI-visible warnings and quarantine filename are retained.

### 4. Process-death recovery

**Before:** Old `running` and `pending` records were changed to a generic error on load, with no reliable recovery reason for the AI.

**Change:**
- On the first serialized load after process restart, stale `running`/`pending` tasks become explicit interrupted errors.
- Adds `recoveredAt` and `recoveryReason: app_process_ended`.
- Clears transient execution/cancellation fields and publishes a useful progress message.
- Retry eligibility is recalculated only for supported task kinds with a retained safe payload and remaining attempt budget.
- Recovery is persisted before normal task operation proceeds; a failed recovery write remains visible as `write_error`.

### 5. Locking and snapshot consistency

**Change:**
- Task JSON is copied under its task monitor before serialization.
- Task loading is serialized and runs once, including when there is no history file.
- Executor-rejection and worker-finalization save calls occur after releasing the task monitor, avoiding reverse task/persistence lock acquisition.
- Existing single-task admission and cancellation/finalization behavior from Phases 17–18 is preserved.

### 6. AI-agent observability through the existing feature

The existing Android Local `/task/list` result now includes a `persistence` object with:
- persistence state and storage mechanism;
- last successful write and recovery timestamps;
- interrupted-task and invalid-record counts;
- history truncation status;
- warnings and write errors;
- preserved quarantine filename.

The existing AI `task_list` tool renders those fields and identifies tasks recovered after app restart. No new test-only or manual interface was introduced.

## Independent second review

Reviewed the final implementation for:
- failure before/after `AtomicFile.finishWrite()`;
- unreadable JSON and malformed individual records;
- quarantine failure and fail-closed overwrite prevention;
- process restart while tasks were `running` or `pending`;
- large results, parameter payloads, and history size limits;
- retry safety after interrupted execution;
- task-monitor/persistence-lock ordering;
- backward compatibility with Phase 18 task-history JSON;
- consistency between canonical AI bridge modules and generated Android assets.

No duplicate task-list interface or manual test feature was added. Generated bundles were rebuilt from the canonical 34-module manifest.

## Verification results

| Verification | Result |
|---|---:|
| Phase 17 cancellation + Phase 18 admission + Phase 19 persistence tests | **34/34 pass** |
| Broader 20-file cross-phase regression selection | **197/197 pass** |
| Root `verify-*.cjs` scripts | **60/60 pass** |
| JavaScript syntax checks | **Pass** |
| Canonical/generated Android bundle byte parity | **Pass** |
| Isolated Kotlin persistence-method syntax/type check with Android/JSON stubs | **Pass** |
| Bundle rebuild from canonical manifest | **Pass** |
| ZIP integrity | **Pass** |

The isolated Kotlin check compiles the extracted persistence methods against lightweight API stubs. It verifies Kotlin syntax and type shape only; it is not an Android SDK compile or proof of `AtomicFile` device behavior.

## Environment limitations

This environment has `kotlinc`, but no Android SDK, Gradle executable, or ADB. Therefore, Phase 19 does **not** claim:
- full Android Kotlin/Gradle compilation;
- APK/AAB build, installation, or signing validation;
- emulator or physical-device verification;
- forced process-kill recovery on an actual device;
- real filesystem fault-injection against Android's `AtomicFile` implementation.

Source-level regression verification is complete for this phase, but Android build and device acceptance remain outstanding. Production readiness is not claimed.

## Changed files

1. `app/src/main/java/com/codespace/android/MainActivity.kt`
2. `codespace-core-3.18.4/src-js/08-tools.js`
3. `codespace-core-3.18.4/src-js/09-browser-bridge.js`
4. `codespace-core-3.18.4/js/app.js`
5. `app/src/main/assets/codespace-web/js/08-tools.js`
6. `app/src/main/assets/codespace-web/js/09-browser-bridge.js`
7. `app/src/main/assets/codespace-web/js/app.js`
8. `codespace-core-3.18.4/tests/phase19-android-task-persistence.test.js`
9. `CODESPACE-V51.28-FORENSIC-AUDIT-PHASE19.md`

No checked-in native ELF binary, toolchain pin, external dependency version, or desktop-only feature was changed.
