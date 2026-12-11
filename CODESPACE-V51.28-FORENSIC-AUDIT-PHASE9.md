# CodeSpace v51.28 — Forensic Audit / Phase 9

**Baseline:** `CodeSpace-Android-v51.28-Audit-Phase8.zip`  
**Scope:** Android 16 KB page-size readiness, native ELF `PT_LOAD` alignment, `GNU_RELRO` safety, and reproducible NDK build paths.  
**Result:** Added 16 KB linker flags to all in-repository native build paths and a Gradle pre-build gate that rejects non-compliant ARM64 native inputs.

## Executive summary

Phase 9 focused on the Android 16 KB memory-page transition. Android 15 and later support 16 KB page-size devices. NDK r27 defaults to 4 KB ELF alignment, so native code built with this project's pinned NDK `27.2.12479018` must pass explicit linker flags:

```text
-Wl,-z,max-page-size=16384
-Wl,-z,common-page-size=16384
```

Those flags are now applied to the Gradle PTY compiler, the Termux on-device PTY compiler, the GNU Bash cross-build, and CMake targets. A new `verifyAndroidNativeElfAlignment` task runs before APK build and JNI merge tasks. It inspects every Android ARM64 native ELF candidate that is available at build time, including generated JNI libraries, Node Mobile's `libnode.so`, the bundled Bash executable when present, and `.so` files under Android assets.

The verifier checks ELF64/little-endian/AArch64 identity, program-header bounds, every `PT_LOAD` segment's alignment and ELF offset/address congruence, and the Android 16 KB `GNU_RELRO` rule. The RELRO rule rejects a non-aligned end only when writable data follows in the same `PT_LOAD` segment and shares the same 16 KB page. It does not reject a full RELRO segment merely because its end is not page-aligned when no writable tail follows in that segment.

## Confirmed findings and fixes

### 1. NDK r27 native rebuilds could silently regress to 4 KB ELF alignment

**Before:** The checked-in native binaries were aligned, but future PTY, Bash, and CMake rebuilds did not consistently request 16 KB alignment. NDK r27 uses 4 KB defaults unless the linker options are supplied.

**Fix:** Added both 16 KB linker flags to:

- `app/build.gradle` — direct NDK PTY compilation
- `AndroidTermuxNativePtyBuilder.kt` — on-device Termux PTY compilation
- `scripts/build-bash-android.sh` — Bash executable cross-compilation
- `app/src/main/cpp/CMakeLists.txt` — CMake-built native targets

### 2. Android build did not inspect every packaged native ELF

**Before:** PTY staging checked JNI symbols and dependencies, but there was no single pre-build gate for page alignment across the app's other native inputs.

**Fix:** Added `verifyAndroidNativeElfAlignment`, wired into `preBuild` and JNI merge tasks. It checks:

- Generated `arm64-v8a` JNI libraries, including `libc++_shared.so`, `libcodespace_pty.so`, `libcodespace_node.so`, and `libcodespace-node-runner.so`
- Node Mobile's downloaded `jni/arm64-v8a/libnode.so`
- Generated ARM64 Bash executable when the build host produces it
- Native `.so` assets, including the AntiGem OpenCode bridge

A misaligned binary now fails the Android build instead of being silently packaged.

### 3. NDK root discovery did not inspect Gradle's local SDK configuration or exact revision

**Before:** Native build discovery used environment variables, SDK environment roots, and CodeSpace toolchain roots. It did not read `local.properties`, and an environment variable could point at an unintended NDK revision.

**Fix:** Added `local.properties` `sdk.dir` discovery and exact `source.properties` revision validation against the configured `27.2.12479018`. The PTY and Bash build tasks now use only the expected NDK revision.

### 4. Checked-in ELF and RELRO review

All five checked-in ARM64 ELF files were inspected:

- `libc++_shared.so`
- `libcodespace-node-runner.so`
- `libcodespace_node.so`
- `libcodespace_pty.so`
- `libcodespace_opencode_bridge.so`

All five passed `PT_LOAD` 16 KB alignment and the RELRO rule. The initially suspicious `libc++_shared.so` RELRO segment was checked against the actual containing writable `LOAD`: the RELRO segment occupies that load's full remaining range, so there is no writable tail in the same load. It is therefore not reported as a confirmed RELRO defect.

## NDK version decision

The project remains pinned to NDK `27.2.12479018`. The current official Android NDK download page lists NDK r30 (`30.0.16248370`) as the latest stable LTS. NDK r28 and newer enable 16 KB alignment by default, while r27 supports it through the explicit linker flags added in this phase.

No NDK upgrade was made without a working Android SDK/Gradle build environment. A later upgrade should validate AGP 8.7.3, Chaquopy 17.2.0, Node Mobile 24.22.1-0, Termux PTY compilation, and the app's shared C++ runtime together before changing the pinned revision.

## Verification

| Check | Result |
|---|---:|
| Focused Phase 5/8/9 UWB, SAF, build-preflight and native ELF regression set | **99/99 passed** |
| Root `verify-*.cjs` scripts | **60/60 passed** |
| Checked-in ARM64 ELF files | **5/5 passed** PT_LOAD + RELRO validation |
| RELRO negative/positive synthetic cases | **2/2 passed** (unsafe writable tail rejected; full RELRO accepted) |
| Bash build script syntax (`bash -n`) | **Passed** |
| ZIP integrity | Verified after packaging |
| Full Gradle configuration / `assembleDebug` / APK | **Not run** — no Gradle executable/wrapper or Android SDK/NDK in this environment |
| Downloaded Node Mobile `libnode.so` | Not inspected here; the new Gradle gate will inspect it during build |
| Generated Bash executable | Not generated here; the new Gradle gate will inspect it during build |
| Emulator / 16 KB Android device / physical-device tests | **Not run** |

## Files changed versus Phase 8

- **7 existing files modified:**
  - `app/build.gradle`
  - `app/src/main/cpp/CMakeLists.txt`
  - `app/src/main/java/com/codespace/android/AndroidTermuxNativePtyBuilder.kt`
  - `scripts/build-bash-android.sh`
  - `verify-android-bash-runtime.cjs`
  - `verify-android-pty.cjs`
  - `codespace-core-3.18.4/tests/phase8-android-build-preflight.test.js`
- **1 new regression test:** `codespace-core-3.18.4/tests/phase9-android-16kb-elf-alignment.test.js`
- **1 new audit report:** this file
- **0 files deleted**
- No application UI, Kotlin runtime, or JavaScript bundle changes.

## Remaining blockers / next validation steps

1. Run a real Gradle `assembleDebug` with JDK 17+, Android SDK Platform 35, Build Tools, and NDK `27.2.12479018`.
2. Confirm the downloaded Node Mobile `libnode.so` passes the new ELF/RELRO gate; if not, obtain a verified 16 KB-compatible Node Mobile runtime rather than bypassing the gate.
3. Confirm the generated Bash executable passes the same gate on a supported build host.
4. Inspect the final APK's native library ZIP alignment and manifest with Android SDK Build Tools / APK Analyzer.
5. Install and test on both a normal 4 KB Android device and a 16 KB page-size Android 15+ environment, including terminal startup, Node runtime, Bash fallback, and AntiGem bridge startup.
6. Re-evaluate NDK r30 adoption only after the full native dependency and runtime compatibility matrix can be built and tested.

**Release status:** Source-level 16 KB build protections and checks are implemented and verified. APK and 16 KB device validation remain pending.

## References

- Android Developers — [Support 16 KB page sizes](https://developer.android.com/guide/practices/page-sizes)
- Android Developers — [NDK Downloads](https://developer.android.com/ndk/downloads)
- Android NDK — [r28 changelog](https://android.googlesource.com/platform/ndk/+/refs/heads/main/docs/changelogs/Changelog-r28.md)
