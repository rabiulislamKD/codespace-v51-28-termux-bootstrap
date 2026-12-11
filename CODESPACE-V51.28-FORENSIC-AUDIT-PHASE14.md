# CodeSpace v51.28 — Forensic Audit Phase 14

**Date:** 2026-12-07  
**Baseline:** `CodeSpace-Android-v51.28-Audit-Phase13.zip`  
**Scope:** NDK r27c / libc++ provenance clarification, current toolchain release review, and regression protection.

## Result

Phase 14 resolves an overstatement from the Phase 12/13 reports. The checked-in `app/src/main/jniLibs/arm64-v8a/libc++_shared.so` contains an Android `NT_VERSION` note identifying `r27-beta1` and build ID `11883388`. The project pins NDK r27c (`27.2.12479018`). An upstream issue reports that the official r27c distribution itself contains `libc++_shared.so` with the same `r27-beta1` / `11883388` note/build-ID fingerprint.

Therefore, the note alone does not establish that CodeSpace's runtime was copied from an incorrect NDK or that it has an ABI defect. This audit did not download and compare the official r27c archive byte-for-byte, so it does not claim exact binary identity. The checked-in runtime remains unchanged and SHA-256 pinned.

## Source changes

1. Added `codespace-core-3.18.4/tests/phase14-ndk-r27c-libcxx-provenance.test.js`.
   - Parses ELF64 program headers and `PT_NOTE` records directly, without depending on host `readelf` output.
   - Checks the exact Android ident descriptor size, `r27-beta1` note, build ID `11883388`, and reviewed runtime SHA-256.
   - Guards the project's NDK r27c pin and documents why the note is not, by itself, a proven provenance or ABI failure.
   - Guards Go and Bash toolchain pins until rebuilt artifacts, updated output digests, and Android runtime validation are available.
2. Corrected the Phase 12 native dependency manifest and Phase 12/13 reports to describe the r27c packaging anomaly as upstream-reported, not as a confirmed wrong-toolchain binary.
3. No production Java/Kotlin/C/C++/Gradle runtime behavior or native binary was changed.

## Toolchain release review (2026-12-07)

### Android NDK

- Official Android NDK downloads identify r30 `30.0.16248370` as the latest LTS.
- NDK r31 `31.0.16996043-beta1` is a beta and is not selected for production.
- CodeSpace remains on r27c `27.2.12479018`; no migration was attempted because this environment has no Android SDK/NDK/Gradle build chain to validate AGP 8.7.3, Chaquopy 17.2.0, Node Mobile, CMake, PTY, Bash, and the Go bridge together.
- r27c changelog identifies its LLVM toolchain as clang-r522817c. The checked-in runtime's Android ident note is evaluated separately from the `.comment` strings; `.comment` strings can reflect multiple linked object/toolchain contributions and are not used as a sole provenance verdict.

### Go

- Official Go downloads list Go 1.26.11 as the latest stable patch in the 1.26 line at audit time. Go 1.27.4 is a newer major line with security fixes.
- The Go release dashboard showed 1.26.12 development activity, but the official download page did not list a stable 1.26.12 archive; it is not adopted based on development activity alone.
- CodeSpace remains pinned to Go 1.26.5. Moving to 1.26.11 requires rechecking the `syscall.Faccessat` instruction and patcher contract, building the bridge, updating the expected bridge SHA-256 only from a reproducible verified build, and running Android/Termux runtime tests. The current patcher deliberately fails closed if the opcode changes.
- The official Go 1.26.11 Linux ARM64 archive could not be downloaded in this environment. No toolchain or bridge binary was changed.

### GNU Bash

- GNU's official archive provides the Bash 5.3 source line and a 5.3 patch directory. CodeSpace remains pinned to Bash 5.2.37.
- No Bash 5.3 patch stack was applied because signature-verified source acquisition, Android NDK cross-builds for both supported ABIs, interactive PTY tests, shell script compatibility tests, and generated-binary hash refresh cannot be completed here.

## Second review

- Verified the note parser uses `PT_NOTE`, checks all header/record bounds, and respects 4-byte note alignment.
- Cross-checked the parsed note and build ID with `readelf -n` output from the actual checked-in ELF.
- Verified the runtime SHA-256 is unchanged from the Phase 12 manifest.
- Confirmed no NDK, Go, Bash, Node Mobile, Chaquopy, JNI or app-runtime version was changed.
- Confirmed the Phase 13 Go seccomp patcher remains fail-closed and its bridge output digest remains pinned.
- Re-ran the full focused Android/native/security suite and all root verification scripts after documentation corrections.

## Verification

- Focused Android/native/security regression suite: **115 passed, 0 failed, 0 skipped**.
- New Phase 14 tests: **4/4 passed** (included in the focused suite).
- Root `verify-*.cjs` scripts: **60 passed, 0 failed**.
- ELF Android ident parser and runtime SHA-256 check: passed.
- `node --check` on the new test: passed.
- ZIP integrity: checked during packaging.

## Validation boundary

No official NDK archive download/byte comparison, Go toolchain download/build, AntiGem bridge rebuild, Bash 5.3 cross-build, Gradle configuration/build, APK/AAB packaging, emulator test, or physical-device test was performed. The environment has no Gradle executable/wrapper, Android SDK/NDK, or `adb`. These are source-level, report-level, and checked-in-binary metadata checks only.

## Changed files

- Modified: `CODESPACE-V51.28-FORENSIC-AUDIT-PHASE12.md` (clarification addendum)
- Modified: `CODESPACE-V51.28-FORENSIC-AUDIT-PHASE13.md`
- Modified: `ANDROID-NATIVE-DEPENDENCY-MANIFEST-PHASE12.md`
- Added: `codespace-core-3.18.4/tests/phase14-ndk-r27c-libcxx-provenance.test.js`
- Added: `CODESPACE-V51.28-FORENSIC-AUDIT-PHASE14.md`

No files deleted. No production runtime code or checked-in native binaries changed.

## External references

- Android NDK downloads: https://developer.android.com/ndk/downloads/
- Android NDK releases and r27c changelog: https://github.com/android/ndk/releases
- Upstream-reported r27c libc++ note/build-ID issue: https://github.com/android/ndk/issues/2205
- Go release history: https://go.dev/doc/devel/release
- Go official downloads/checksums: https://go.dev/dl/
- Go release dashboard: https://dev.golang.org/release
- GNU Bash archive: https://ftp.gnu.org/pub/gnu/bash/
