# CodeSpace v51.28 — Forensic Audit Phase 5

**Scope:** Android UWB / SAF workspace path security, approval enforcement, resource bounds, status-token exposure, and locally provable dead scaffolding.

**Baseline archive:** `CodeSpace-Android-v51.28-Audit-Phase4.zip`  
**Baseline SHA-256:** `8d0c6a44340a48184e496398eb890ec3a792591785bd35808ba60ca9f67a71c9`

## Executive result

Phase 5 found and corrected several UWB/SAF issues. It also identified resource and protocol gaps that require a separate end-to-end streaming/backpressure design and were intentionally not represented as completed.

- Node suite: **777 passed, 0 failed, 2 skipped** across **88 test files** (run in bounded batches).
- Root `verify-*.cjs` scripts: **60/60 passed**.
- Phase 5 focused tests: **5/5 passed**.
- Production Java SAF-path helper harness: **25/25 checks passed** using the host JDK.
- Canonical JS modules and Android mirrors: **35/35 byte-identical**.
- Generated `app.js` bundle: canonical and Android copies byte-identical (**1,132,580 bytes**).
- Relative to the Phase 4 source archive, the application/test/review-script change set is **5 files modified, 3 files added, 0 files deleted**. The Phase 5 report is included as an additional archive artifact.

The two skipped tests are device-only real WebSocket smoke tests requiring an ARM64 Android runtime. They are not counted as passes.

## Confirmed defects and corrections

### 1. SAF virtual-root URI was corrupted by path normalization

`UWBProtocol.normalizePath()` previously collapsed every repeated slash. That transformed the protocol root `saf://workspace` into `saf:/workspace`, breaking the URI-prefix assumptions in `resolvePath()` and parent/name resolution. Some operations then treated `saf:` or `workspace` as ordinary directory components.

**Correction:** Added `SafWorkspacePath.java` as one shared, host-testable implementation. It preserves the `saf://workspace` authority, derives workspace-relative paths, rejects absolute/foreign URI paths, traversal segments, empty path segments, control characters, overlong segments, and Windows reserved device names. UWB path validation and normalization now delegate to this helper. `resolvePath()` and `getParentAndName()` validate the original input before normalization so duplicate separators cannot be normalized away before validation. Leading `./` relative paths remain compatible.

### 2. Destructive UWB operations bypassed the advertised approval policy

The bridge advertised `destructive: ask`, but the service creates `UWBFileOperations` without an interactive approval callback. The old helper treated a missing callback as headless auto-approval, so rename/delete could proceed without the requested approval.

**Correction:** Rename and delete now require an interactive approval callback and fail closed if one is unavailable. The current headless UWB service has no interactive approval UI, so remote rename/delete are deliberately denied until a proper native confirmation flow exists. Non-destructive workspace edits retain their existing `fsEdit: allow` behavior. This is an intentional safety trade-off, not a claim that remote destructive operations remain available.

### 3. Long-lived device token was included in a broadcast status payload

`UWBBridgeService.sendStatusBroadcast()` included the device token in an implicit broadcast. The status JSON returned through `getStatus()` also exposed the token despite the activity obtaining it through a separate internal method.

**Correction:** Removed the token from both status payloads and made the status broadcast package-scoped with `setPackage(packageName)`. The service remains non-exported. The internal `getDeviceToken()`/session-token methods are retained for app-owned authentication flows.

### 4. UWB watcher and batch resource limits were inconsistent or unenforced

The bridge advertised a watcher limit of 10 while the worker pool and actual watcher cap supported only 4. The directory-watch snapshot recursively enumerated without depth or entry limits. `list_files` accepted an unbounded caller-supplied `maxDepth`, and batch operations did not enforce the advertised maximum of 100.

**Correction:** The shared watcher limit is now 4 and is used by both the handler and bridge-info response. Watch snapshots stop at 2,000 entries and depth 16. `list_files.maxDepth` is clamped to 0–16. Batch operations reject arrays larger than `MAX_BATCH_OPS` (100) before executing any item.

### 5. Streaming was falsely advertised as implemented

The server advertised `Capability.STREAM = true` and three concurrent streams, but `UWBMessageHandler` did not route `stream_file`; the connector did not assemble `stream_start`/`stream_chunk`/`stream_end` events into a completed file result. A native `streamFile()` helper and JS connector method existed, but they were not connected end-to-end.

**Correction:** The server now reports stream capability as false and `maxConcurrentStreams` as zero. The incomplete helper/API was retained rather than deleted or falsely certified. End-to-end streaming remains an open feature gap requiring bounded chunk framing, cancellation, backpressure, and checksum verification.

### 6. Dead UWB file-operation scaffolding

A project-wide reference search found no consumers of `pendingWrites`, `operationCounter`, `approvalExecutor`, or the `PendingWrite` data class in `UWBFileOperations.kt`. The executor was never submitted work and had no shutdown path; the map/counter were inert.

**Correction:** Removed these unreferenced fields/type and the imports/comments used only by them. This was a narrowly proven dead-code removal; no JS source mirrors or generated bundles were deleted.

## Residual risks — not fixed in Phase 5

1. **Unbounded WebSocket outbound queue:** `UWBWebSocketServer.WSConnection.writeQueue` is a `ConcurrentLinkedQueue` with no byte ceiling or backpressure. A slow client can retain queued frames. `MAX_QUEUED_BYTES` exists in protocol constants but is not enforced.
2. **Large in-memory read responses:** `readFile()` allows files up to 100 MB and creates a byte buffer plus encoded/string/JSON representations. Several concurrent requests can multiply memory pressure. The current streaming path is not wired, so this requires a coordinated transport fix rather than a local arbitrary file-size change.
3. **WebSocket connection/receive bounds:** The server accepts connections without a visible maximum connection count. Each connection uses a fixed 16 KiB receive buffer; oversized or incomplete incoming frames can terminate the connection rather than receiving a deliberate bounded-protocol error. Frame-size validation and handshake bounds need a dedicated review.
4. **Queue constants are not all active:** `MAX_QUEUED_OPERATIONS` and `MAX_QUEUED_BYTES` remain declarations without corresponding UWB enforcement. The request and watcher executors themselves have bounded queues, but that does not bound all socket output memory.
5. **SAF provider materialization:** The watcher snapshot is now bounded after `DocumentFile.listFiles()` returns. Some document providers may materialize a large child array before the application can apply its entry cap.
6. **Headless destructive operations:** Rename/delete over UWB remain unavailable until a visible, user-confirmed approval mechanism is implemented. This limitation is intentional under the current security contract.
7. **Process containment:** Android terminal/Termux processes still execute under the app's UID and granted Android permissions. SAF mirroring and path validation are safeguards, not an OS-level sandbox.

## Second-review checklist

- [x] Shared SAF root parser is used by UWB path normalization/validation.
- [x] Original caller path is checked before normalization in path-resolution boundaries.
- [x] Java helper compiled and executed by host JDK; 25 edge-case assertions passed.
- [x] Rename/delete fail closed in headless mode when interactive approval is missing.
- [x] Device token removed from status JSON and broadcast; broadcast package-scoped.
- [x] Watcher concurrency, depth, and entry counts are bounded consistently with advertised limits.
- [x] Batch array length checked against the advertised maximum before execution.
- [x] Unsupported streaming capability is no longer advertised as available.
- [x] Dead scaffolding removal confirmed with project-wide symbol search.
- [x] Existing canonical JS source/mirror and generated bundle pairs rechecked byte-for-byte.
- [x] All 60 root verifiers pass after updating the watcher-limit verifier to assert the shared constant.

## Changed files

### Modified (5)
- `app/src/main/java/com/codespace/android/UWBBridgeService.kt`
- `app/src/main/java/com/codespace/android/UWBFileOperations.kt`
- `app/src/main/java/com/codespace/android/UWBMessageHandler.kt`
- `app/src/main/java/com/codespace/android/UWBProtocol.kt`
- `verify-android-background-resource-bounds.cjs`

### Added (3)
- `app/src/main/java/com/codespace/android/SafWorkspacePath.java`
- `codespace-core-3.18.4/tests/java/SafWorkspacePathHarness.java`
- `codespace-core-3.18.4/tests/phase5-android-saf-uwb-security.test.js`

No source files were deleted.

## Build and device-validation boundary

This environment has `javac` and `kotlinc`, but no Gradle executable, no Gradle wrapper in the archive, no Android SDK platform `android.jar`, and no `adb`. Therefore:

- The pure Java production helper was compiled and executed on the host JDK.
- Node regression tests and root verifiers were executed.
- A full Android/Kotlin Gradle compile, APK build, install, emulator smoke test, and physical-device test were **not** performed.
- The two ARM64 device smoke tests remain skipped, not passed.

**Verdict:** Phase 5 source and regression verification passed. UWB/SAF path, approval, token exposure, and several resource-bound defects were corrected. UWB socket backpressure, frame/connection bounds, and large-file streaming remain open security/performance work for the next phase.
