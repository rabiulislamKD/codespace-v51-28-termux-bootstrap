# CodeSpace v51.28 — Forensic Audit Phase 15

**Date:** 2026-12-07  
**Baseline:** `CodeSpace-Android-v51.28-Audit-Phase14.zip`  
**Scope:** Android native runtime integration paths: Node Mobile JNI/service/runner, PTY JNI, Chaquopy readiness, Bash installation, and the AntiGem bridge staging path.

## Result

Phase 15 found and corrected two Node runtime integration/diagnostic defects.

### 1. Node startup crash could leave a session stuck as `running`

`NodeRuntimeService` loads `libnode` and `libcodespace_node` in its `:node_runtime` process during class initialization. A missing or incompatible library can terminate that process before `onCreate()` or `onStartCommand()` runs. The caller had already written the session's initial `running` status, but the service never reached its Kotlin error handler to update the status. The previous snapshot reconciliation also required a positive PID, so this early failure could remain reported as running.

**Fix:**
- Added `reconcileNodeRuntimeProcessExit` to `MainActivity`.
- Applies a 5-second startup grace period using the session's recorded `startedAt` timestamp.
- Reconciles only when `ActivityManager.runningAppProcesses` is available and positively omits the `:node_runtime` process.
- Treats a null/unavailable process list as unknown and does not falsely mark the session dead.
- Runs during foreground Node polling and background/session snapshot reads.
- Returns the startup failure reason in `stderr` for foreground requests.

### 2. Node core runtime readiness was incorrectly tied to the optional runner

The prior runtime capability rows could mark the Node runtime unavailable when `libcodespace-node-runner.so` was missing or non-executable. That runner is needed for `child_process.fork()` and the advertised child-process path, but the embedded `node::Start` runtime itself is loaded from `libnode.so` and `libcodespace_node.so`. Core script execution does not require the standalone runner.

**Fix:**
- Added `nodeNativeLibrariesMissing()` to verify the required packaged `libnode.so` and `libcodespace_node.so` files.
- `available` and `executionAvailable` now describe the presence of the required Node runtime libraries, rather than runner presence alone.
- Reports missing native libraries, native library directory, and clarifies that actual library loading occurs in the isolated `:node_runtime` process.
- `supportsChildProcesses`, `supportsFork`, and `languageServerNodeRunnerBundled` remain separately gated by the runner's file and executable status.
- Node run requests fail early with a clear error if required native libraries are absent.

## Integration review

### Node Mobile
- Kotlin service declares `nativeStartNode` and `nativeStopNodeProcessGroup`; both matching C++ JNI exports are present.
- `libnode` is loaded before `libcodespace_node` in the dedicated service process.
- The standalone runner is a separate executable entry point calling `node::Start`, linked against the same imported Node Mobile library and packaged under its `.so` name in `nativeLibraryDir`.
- Runner presence is no longer conflated with basic embedded Node availability.

### PTY
- All nine Kotlin `NativePty` methods were checked against their corresponding C++ JNI exports.
- Existing runtime ABI probes remain in place and exercise invalid-input behavior without creating a PTY.
- No PTY implementation or binary was changed in this phase.

### Chaquopy / Python
- Startup remains asynchronous on the main app process.
- `pythonReady` becomes true only after `Python.start(AndroidPlatform(...))` succeeds.
- Python execution rejects requests until startup has succeeded.
- The app's own execution-boundary wording remains explicit: Python runs under the Android app UID and is not an OS-level sandbox.

### Bash
- The bundled Bash asset is SHA-256 checked before publication.
- The temporary file is made owner-executable and published with same-directory `Os.rename`.
- Runtime use requires a readable, executable file and the expected version stamp.
- No Bash binary or installer implementation was changed.

### AntiGem bridge
- The packaged bridge asset is checked against its pinned SHA-256 before staging.
- The Termux-side staged executable is chmod 0700, hash-checked after decoding, and moved into place only after verification.
- No bridge binary or staging implementation was changed.

### APK packaging
- The project remains ARM64-only (`abiFilters 'arm64-v8a'`) and uses native-library extraction.
- Existing pre-build and final-APK ELF/16 KB verification remains enabled.
- This phase did not produce an APK, so packaging-time runtime behavior remains unvalidated.

## Second review

- Confirmed startup reconciliation does not mark a session dead before the 5-second grace period.
- Confirmed null process-list results are treated as unknown, not process death.
- Confirmed both foreground polling and background snapshots call the same reconciliation helper.
- Confirmed startup failure detail reaches foreground `stderr`.
- Confirmed core Node execution is independent of optional child-process runner availability.
- Confirmed Node runner remains required for `fork`/child-process capabilities and language-server Node runner reporting.
- Confirmed Kotlin/Java source JNI method names pair with the native C++ exports.
- Confirmed no checked-in ELF, toolchain pin, Gradle configuration, CMake file, or unrelated UI feature changed.

## Verification

- Focused Android/native/security regression suite: **117 passed, 0 failed, 0 skipped**.
- New Phase 15 integration tests: **9/9 passed** (included in the focused suite).
- Root `verify-*.cjs` scripts: **60 passed, 0 failed**.
- Android Node runtime root verifier: **50/50 passed**.
- New test and updated Node verifier: `node --check` passed.

A broad run of every `codespace-core-3.18.4/tests/*.test.js` file exceeded the 15-minute execution window after reporting 545 completed subtests. It was terminated by the environment timeout and is **not** counted as a successful full-suite run. The focused Android/native suite and all 60 root verifiers completed successfully afterward.

## Validation boundary

No Gradle configuration/build, Kotlin Android app compile, CMake/NDK build, APK/AAB packaging, Node Mobile native load on Android, Chaquopy device startup, PTY session test, Bash execution on device, AntiGem Termux execution, emulator test, or physical-device test was performed. This environment has no Android SDK/NDK/Gradle wrapper/executable or `adb`. Results are source-level integration checks and host-side regression tests only.

## Changed files

- Modified: `app/src/main/java/com/codespace/android/MainActivity.kt`
- Modified: `verify-android-node-runtime.cjs`
- Added: `codespace-core-3.18.4/tests/phase15-android-native-runtime-integration.test.js`
- Added: `CODESPACE-V51.28-FORENSIC-AUDIT-PHASE15.md`

No files deleted. No checked-in native binary, Node Mobile/Go/Bash/NDK/Chaquopy version pin, C++ source, Gradle build configuration, or generated JS bundle changed.
