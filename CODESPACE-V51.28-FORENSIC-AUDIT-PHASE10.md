# CodeSpace v51.28 — Forensic Audit / Phase 10

**Baseline:** `CodeSpace-Android-v51.28-Audit-Phase9.zip`  
**Scope:** NDK r30 migration assessment, native dependency compatibility review, and final APK native ELF/ZIP alignment verification.  
**Result:** Added a post-packaging APK verifier which inspects every `.so` in the final APK and the optional extensionless Android/Bionic Bash executable. Kept NDK r27 pinned because a complete native build and device matrix could not be run in this environment.

## Executive summary

Phase 10 closes a verification gap in Phase 9: the build previously checked source/staging native inputs before packaging, but did not inspect the final APK. A new post-package check now opens the APK, extracts each packaged native `.so`, validates its ARM64 ELF `PT_LOAD` alignment and GNU_RELRO rule using the existing strict parser, and also checks the bundled Bash executable if present. If a future build packages uncompressed `.so` files, the verifier invokes Android Build Tools `zipalign -c -P 16 -v 4` and fails closed if the tool is missing or reports an alignment error.

The project currently sets `useLegacyPackaging = true`, which means APK `.so` entries use the legacy compressed convention. In that configuration, 16 KB ZIP alignment is not required for those compressed `.so` entries; ELF segment alignment remains required. The verifier still detects packaging changes and applies the ZIP check if native libraries become uncompressed.

## NDK r30 compatibility decision

The official Android NDK downloads page identifies NDK r30 (`30.0.16248370`) as the current stable LTS. Android's 16 KB guidance states that NDK r28 and newer produce 16 KB-aligned native binaries by default, while r27 and lower require the explicit `max-page-size` and `common-page-size` linker flags.

The project remains pinned to NDK `27.2.12479018` for this phase. This is deliberate, not an oversight:

- All in-repository native rebuild paths already supply both required 16 KB linker flags.
- The NDK version is validated exactly against `source.properties` before use.
- The PTY, Bash, and CMake native build paths have source-level coverage for the pinned toolchain.
- NDK r30 has not been installed in this environment, and there is no Gradle wrapper/executable, Android SDK/NDK, or `adb` available to run a real build.
- Changing the pinned NDK without a full native build would risk unverified changes to the PTY toolchain, C++ runtime packaging, Bash build, and generated outputs.

NDK r30 is the recommended next migration candidate, but should be adopted only after the full build and runtime matrix below passes.

## Dependency compatibility assessment

| Component | Project pin | Phase 10 assessment |
|---|---:|---|
| Android Gradle Plugin | 8.7.3 | Above Android's 8.5.1 minimum guidance for 16 KB uncompressed native APK packaging. No AGP upgrade made. |
| Kotlin Gradle plugin | 2.0.21 | No NDK-specific incompatibility established by source review. Kotlin compilation was not run. |
| Chaquopy | 17.2.0 | Current Chaquopy documentation supports AGP 7.3.x through 9.5.x; project AGP 8.7.3 is inside that range. Chaquopy's native runtime is prebuilt, so its packaged `.so` files must be checked in the final APK. |
| Node.js Mobile | 24.22.1-0 | Pinned prebuilt archive, verified by SHA-256 at build time. Archive was not downloaded in this environment; its actual `libnode.so` remains subject to the build-time and final-APK ELF gates. |
| Termux PTY builder | In-app clang toolchain | Uses Android API 26 target and explicit 16 KB linker flags. A device-side compile was not possible here. |
| GNU Bash | NDK cross-build | Uses the discovered pinned NDK and explicit 16 KB linker flags. Generated Bash binary was not available for inspection. |

No claim is made that NDK r30 has been tested with the complete CodeSpace native dependency chain. Chaquopy's documented AGP compatibility range is evidence for AGP/Chaquopy compatibility, not proof of a successful full application build.

## Source changes

### 1. Final APK ELF verification

`app/build.gradle` now attaches a post-action to the AGP `package…Debug` and `package…Release` tasks. It:

- Locates APK outputs belonging to that packaging task (does not scan stale APKs from other variants).
- Opens the final APK as a ZIP archive.
- Extracts and validates every packaged `.so`, including native libraries contributed by Gradle plugins such as Chaquopy.
- Validates the extensionless `assets/.../codespace-runtime/bash/arm64-v8a/bash` executable when present.
- Reuses the existing strict ARM64 ELF parser and GNU_RELRO writable-tail rule.
- Runs the 16 KB `zipalign` check when packaged `lib/*.so` entries are stored/uncompressed.
- Fails the packaging task if no APK output or no native ELF entries can be verified, or if any ELF/ZIP check fails.
- Removes its temporary extraction directory in a `finally` block.

### 2. No duplicate verifier

The final APK verifier deliberately reuses `androidElf16kAlignment` and `requireAndroidElf16k`; it does not add another ELF parser. The existing pre-build gate remains useful because it fails earlier, while the new post-package gate validates what is actually delivered.

### 3. Regression test

Added `codespace-core-3.18.4/tests/phase10-android-final-apk-native-verification.test.js` to assert that final APK scanning, optional Bash inspection, package-task wiring, conditional ZIP alignment, and the pinned NDK r27 protections remain present.

## Second review

A separate review was performed after implementation:

- Confirmed the post-package check runs after AGP's package task action, rather than before packaging.
- Restricted wiring to Debug/Release package tasks so AndroidTest package tasks are not incorrectly required to expose a main APK.
- Confirmed all `.so` files are inspected regardless of whether they originate from app JNI folders, plugin-provided runtimes, or app assets.
- Added a separate path for the extensionless Bash ELF; otherwise it would have been missed by a `.so`-only scan.
- Confirmed compressed native libraries do not incorrectly trigger a ZIP alignment check; uncompressed libraries require Build Tools `zipalign` with the 16 KB option.
- Confirmed the implementation reuses the existing parser rather than duplicating ELF logic.
- Confirmed temporary extracted files are removed even when validation throws.
- Re-ran the regression set and root verifiers after the second review.

## Verification results

| Check | Result |
|---|---:|
| Focused Phase 5/7/8/9/10 + Phase 26 regression suite | **100/100 passed** |
| Root `verify-*.cjs` scripts | **60/60 passed** |
| New Phase 10 focused test | **3/3 passed** |
| Phase 9 checked-in ELF tests | Passed as part of the 100-test set |
| Bash build script syntax (`bash -n`) | Passed |
| Source second review | Passed; no duplicate ELF parser introduced |
| ZIP integrity | Verified after packaging |
| Gradle configuration / `assembleDebug` / `assembleRelease` | **Not run** — Gradle executable/wrapper and Android SDK/NDK unavailable |
| Final APK verifier execution against a real APK | **Not run** — no APK was built |
| Node Mobile downloaded `libnode.so` | Not inspected; final build gate will inspect it |
| Generated Bash executable | Not generated; final build gate will inspect it if present |
| 4 KB / 16 KB Android device or emulator | Not run; `adb` unavailable |

## Changed files versus Phase 9

- `app/build.gradle` — added final APK native verification and conditional ZIP alignment check.
- `codespace-core-3.18.4/tests/phase10-android-final-apk-native-verification.test.js` — new regression test.
- `CODESPACE-V51.28-FORENSIC-AUDIT-PHASE10.md` — this report.
- No source files deleted.
- No UI, Kotlin runtime, JavaScript application bundle, or dependency version changes.

## Remaining validation / next step

1. On a supported Linux/macOS build host, install JDK 17+, Android SDK Platform 35, Build Tools 35.0.0+, and NDK r27.2.12479018; run `:app:assembleDebug` and `:app:assembleRelease`.
2. Confirm the post-package verifier finds and validates every final APK native library, including Chaquopy and Node Mobile, plus Bash when generated.
3. Build an AAB and inspect `bundletool dump config --bundle=...` for `PAGE_ALIGNMENT_16K`; APK post-package verification does not replace AAB validation.
4. Test the APK on a 4 KB Android environment and a 16 KB Android 15+ environment. Exercise Python startup, Node runtime/Inspector, PTY terminal, Bash fallback, and AntiGem bridge.
5. Only then switch `ndkVersion` and `androidNdkVersion` to `30.0.16248370`, remove r27-only flags only after validating every native build path, and rerun the entire matrix.

## References

- Android Developers — NDK Downloads: https://developer.android.com/ndk/downloads/
- Android Developers — Support 16 KB page sizes: https://developer.android.com/guide/practices/page-sizes
- Android Developers — `JniLibsApkPackaging.useLegacyPackaging`: https://developer.android.com/reference/tools/gradle-api/8.3/com/android/build/api/variant/JniLibsApkPackaging
- Chaquopy 17.2 — Gradle plugin compatibility: https://www.chaquo.com/chaquopy/doc/current/android.html
- Chaquopy 17.2 — Version summary: https://chaquo.com/chaquopy/doc/current/versions.html

**Release status:** Final APK verification is now wired into source, and all available source-level regression checks pass. The APK/AAB build and Android device compatibility remain unverified until run on a complete Android build host.
