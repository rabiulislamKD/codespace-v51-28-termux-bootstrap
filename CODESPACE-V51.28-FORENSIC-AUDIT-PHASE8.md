# CodeSpace v51.28 — Forensic Audit / Phase 8

**Baseline:** `CodeSpace-Android-v51.28-Audit-Phase7.zip`  
**Scope:** Android build reproducibility, Gradle/plugin compatibility, NDK discovery, native JNI packaging readiness, and build/test environment diagnostics.  
**Result:** One confirmed build-script integration defect fixed. Full APK build and device validation remain blocked by missing Android build tooling in this environment.

## Executive summary

Phase 8 reviewed the Android build pipeline rather than adding app features. It found that the PTY native build accepted several NDK installation locations, but the Bash runtime packaging task only checked `ANDROID_NDK_HOME`. This could silently skip bundled Bash when the NDK was installed through `ANDROID_NDK_ROOT`, the configured Android SDK's NDK directory, or the CodeSpace toolchain directory. The Bash task now uses the same resolved NDK candidate list as the PTY task and passes the selected path to the build script as `ANDROID_NDK_HOME`.

No Android SDK, NDK, Gradle executable, Gradle wrapper, `adb`, or `sdkmanager` is available in this execution environment. External DNS/network access is also unavailable, so the missing build tools and pinned build-time dependencies could not be installed. No APK or device test is claimed.

## Confirmed finding and fix

### 1. Bash runtime build did not share PTY's NDK discovery

**Before:** `buildNativePtyAndroid` considered `ANDROID_NDK_HOME`, `ANDROID_NDK_ROOT`, `ANDROID_SDK_ROOT/ndk/27.2.12479018`, and `CODESPACE_TOOLCHAIN_HOME` candidates. `prepareBashRuntime` only checked `ANDROID_NDK_HOME`, even though `scripts/build-bash-android.sh` itself accepts both `ANDROID_NDK_HOME` and `ANDROID_NDK_ROOT`.

**Impact:** A valid NDK found by the PTY task could still be ignored by the Bash task. The Bash task would skip the bundled Bash asset and rely on the Termux runtime fallback.

**Fix:** Resolve `bashNdkRoot` from the shared `ptyNdkRoots` candidates, require an existing `toolchains/llvm` directory, use that result to decide whether Bash can be cross-compiled, and pass the selected path into the script as `ANDROID_NDK_HOME`.

**Independent second review:** Confirmed that the shared list includes both standard NDK environment variables, SDK-managed NDK, and CodeSpace toolchain paths; confirmed the selected directory is checked for `toolchains/llvm`; confirmed the shell script accepts the passed `ANDROID_NDK_HOME`; and added a regression assertion against the stale `ANDROID_NDK_HOME`-only condition/message.

## Build configuration assessment

| Item | Project setting / finding |
|---|---|
| Android Gradle Plugin | 8.7.3 |
| Kotlin Gradle Plugin | 2.0.21 |
| Chaquopy | 17.2.0 |
| compileSdk / targetSdk | 35 / 35 |
| minSdk | 26 |
| NDK | 27.2.12479018 |
| Java/Kotlin bytecode target | 17 |
| ABI filter | arm64-v8a only |
| Gradle wrapper | Missing (`gradlew`, wrapper JAR, and wrapper properties not present) |
| Android SDK / NDK / adb / sdkmanager | Not installed or configured in this environment |

### Compatibility notes

- AGP 8.7 requires Gradle 8.9 or newer. The project currently has no wrapper to pin that requirement. <https://developer.android.com/build/releases/about-agp>
- Kotlin 2.0.21's documented fully supported AGP range ends at 8.5. The Kotlin documentation notes that newer AGP/Gradle combinations may work, but may encounter warnings or unsupported behavior. This is a compatibility risk to validate, not proof that the current combination fails. <https://kotlinlang.org/docs/gradle-configure-project.html>
- Chaquopy 17.2 supports AGP 7.3 through 9.5 and minSdk 24+, so the project's AGP 8.7.3 and minSdk 26 are within Chaquopy's stated range. <https://chaquo.com/chaquopy/doc/current/versions.html>
- No plugin version was changed in this phase. Upgrading Kotlin/AGP without a real Gradle build could introduce compiler, dependency metadata, or Android plugin regressions.

## Native packaging observations

- The project packages only `arm64-v8a`; the checked-in native libraries inspected in this phase are AArch64 ELF files.
- `libcodespace_pty.so` in the source tree is a legacy JNI artifact. Its dynamic exports include the old `NativePty.start` entry point and do not provide the current `NativePty.startWithEnv` and `NativePty.signal` entry points required by the Gradle task's current ABI contract. The build task has an explicit fallback path which can package this legacy helper while reporting that interactive PTY is unavailable. A valid NDK build or verified Termux-built artifact is required for the current interactive PTY ABI.
- Node.js Mobile, xterm packages, and the Bash source are fetched by build tasks when their verified caches are absent. Their hashes are pinned, but a clean offline build is not currently possible without pre-populated caches.
- `app/google-services.json` package name matches `com.codespace.android`.

## Verification

| Check | Result |
|---|---:|
| New Phase 8 build-preflight regression tests | **4/4 passed** |
| Focused Phase 5/7/8 UWB + build-preflight regression set | **33/33 passed** |
| Root `verify-*.cjs` scripts | **60/60 passed** |
| Node test batch 1 (first 30 files) | **279 passed, 0 failed, 2 skipped** (281 tests) |
| Node test batch 2 (next 30 files, sequential) | **284 passed, 0 failed, 0 skipped** |
| Node test batch 3 | Did not complete; runner stalled after 64 subtests without a final summary |
| Full Android Gradle build / APK | **Not run** — no Gradle wrapper/executable or Android SDK/NDK |
| Emulator / physical device / live SAF / UWB E2E | **Not run** |
| ZIP integrity | Verified after packaging |

The incomplete Node batch 3 is not counted as a pass. The Phase 8 change is limited to Gradle build logic and a new focused test, and the focused regression suite plus all root verifiers pass.

## Files changed versus Phase 7

- **1 existing file modified:** `app/build.gradle`
- **1 new test added:** `codespace-core-3.18.4/tests/phase8-android-build-preflight.test.js`
- **1 audit report added:** `CODESPACE-V51.28-FORENSIC-AUDIT-PHASE8.md`
- **0 files deleted**
- No Android runtime Kotlin/Java or JavaScript connector code changed.

## Remaining blockers / next validation steps

1. Provide a build host with JDK 17+, Gradle 8.9+ (prefer a checked-in wrapper), Android SDK Platform 35, Build Tools, and NDK 27.2.12479018.
2. Run Gradle configuration and `assembleDebug`; capture any real AGP/Kotlin/Chaquopy or dependency failures before changing versions.
3. Ensure a current PTY JNI artifact is built from `native-pty.cpp` or supplied through the verified Termux artifact path; verify all nine required dynamic JNI exports in the packaged APK.
4. Inspect the APK's ABI contents, native dependencies, manifest merge, foreground-service declarations, and 16 KB page-size compatibility of every packaged native library.
5. Install on an ARM64 Android device and test terminal startup/input/resize/exit, Bash fallback, Node runtime startup, SAF large-file operations, UWB connect/revoke/cancel, and background service lifecycle.
6. Revisit TLS/client trust and the app-wide cleartext-traffic policy before exposing the UWB bridge beyond a trusted network.

**Release status:** Source-level build-script fix verified. APK/device release validation is still pending.
