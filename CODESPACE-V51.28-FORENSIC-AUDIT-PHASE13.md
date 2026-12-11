# CodeSpace v51.28 — Forensic Audit Phase 13

**Date:** 2026-12-07  
**Baseline:** `CodeSpace-Android-v51.28-Audit-Phase12.zip`  
**Scope:** NDK/C++ runtime provenance assessment, Go Android seccomp toolchain hardening, Bash upgrade assessment.

## Result

Phase 13 found and fixed a fail-open condition in the AntiGem Go bridge build process. Previously, the build silently skipped the Android `faccessat2` workaround when `llvm-nm` was not available on `PATH`; the Go bridge could then be rebuilt with a host toolchain that had not received the required Android seccomp patch. The binary patch also relied on a fixed virtual-address-to-file-offset formula rather than ELF program headers.

The patch is now a separate, testable Node helper. It requires the Go command's `syscall.Faccessat` symbol, maps the instruction through an executable `PT_LOAD`, checks ELF64/AArch64 identity and segment bounds, and modifies only the exact reviewed instruction bytes. A missing symbol, unexpected opcode, malformed mapping, missing `llvm-nm`, or non-executable mapping fails the build. Optional helper binaries without the symbol are left unchanged.

## Source changes

1. `scripts/build-antigem-opencode-android.sh`
   - Requires `llvm-nm`, accepts an explicit `LLVM_NM` path, and no longer silently skips the Android seccomp workaround.
   - Requires the Go command's `syscall.Faccessat` patch to succeed.
   - Applies the same guarded patch to Go host helper tools only when they contain the symbol.
2. `scripts/patch-go-faccessat2.js` (new)
   - Inspects symbols using `llvm-nm -n`.
   - Validates ELF64 little-endian AArch64 and the program-header table.
   - Maps the target instruction through a file-backed executable `PT_LOAD` rather than assuming a fixed load offset.
   - Validates `p_filesz <= p_memsz`, file bounds, address overflow, and unique mapping.
   - Accepts only the reviewed original opcode `241600b4`; recognizes the patched opcode `b1000014` for idempotency; rejects all other values without modifying the binary.
3. `codespace-core-3.18.4/tests/phase13-android-toolchain-provenance.test.js` (new)
   - Synthetic ELF tests cover successful patching, idempotency, missing required symbol, optional absent symbol, unexpected instruction, and non-executable PT_LOAD rejection.
   - Source assertions preserve the pinned Go/module/NDK and bridge-output integrity contract.

## Toolchain upgrade decisions

### Go

- Existing bridge module declares `go 1.26.5`; the checked-in bridge is pinned to a specific output SHA-256.
- Official Go release history lists Go 1.26.11 (2026-11-10) as the current patch release on the 1.26 line, with security fixes affecting cgo, the Go command, compiler, linker, and `net/http`.
- Official archive SHA-256 for `go1.26.11.linux-arm64.tar.gz`: `6c2f29b458b5add0835f18b776f69c8881a6d88428f1484a6da55755e620757e`.
- **Not upgraded in this phase.** A new toolchain changes the rebuilt bridge bytes and potentially the location/opcode of the syscall patch. The exact ARM64 Go archive could not be downloaded in this environment and no Android/Termux build runtime is available to rebuild the bridge, verify its output hash, and execute it on-device. The current Go 1.26.5 pin and bridge digest remain intact.
- Go 1.27.4 is also current, but it is a major toolchain step beyond the module's declared Go 1.26.5 baseline. It is not adopted here.

### Android NDK and libc++

- Android's NDK downloads page identifies NDK r30 `30.0.16248370` as the 2026 LTS release. NDK r31 is pre-release at the audit date.
- The project remains pinned to NDK `27.2.12479018`, with Phase 9's explicit 16 KB linker flags.
- The checked-in `libc++_shared.so` identifies as `r27-beta1` with Android build ID `11883388`, although the project pins NDK r27c (`27.2.12479018`). Phase 14 found an upstream-reported r27c packaging anomaly with this same note/build-ID fingerprint. The note alone therefore does not establish that the app library came from the wrong NDK; exact archive-byte identity was not established.
- **Not replaced.** No Android SDK/NDK/Gradle installation is available to compare against the official r27c archive, rebuild `libc++_shared.so`, compare exported ABI, and run the Node native runtime. Replacing the shared C++ runtime without that validation would be unsafe.
- NDK r30 migration remains a separate compatibility project covering AGP 8.7.3, Chaquopy 17.2.0, Node Mobile 24.22.1-0, PTY/CMake, Bash, and the Go bridge.

### GNU Bash

- GNU's official archive publishes Bash 5.3 and a Bash 5.3 patch series.
- CodeSpace remains pinned to Bash 5.2.37 with Phase 12's SHA-256 source verification.
- **Not upgraded in this phase.** The Android cross-build and runtime smoke tests are unavailable; a source-version change without generated ARM64 binary, digest refresh, and shell regression/device checks is not accepted.

## Second review

- Confirmed the helper does not patch non-AArch64 or non-ELF input.
- Confirmed only executable, file-backed `PT_LOAD` mappings are eligible.
- Confirmed an absent required symbol and changed instruction layout stop the build instead of allowing an unpatched bridge.
- Confirmed optional tool binaries with no matching symbol are not modified.
- Confirmed the existing bridge output SHA-256, Go module directive, NDK pin, checked-in native ELF inventory, and Phase 12 dependency policy remain unchanged.
- No UI, runtime feature, JNI ABI, checked-in native binary, or dependency version was changed.

## Verification

- Focused Android/native/security regression suite: **123 passed, 0 failed, 0 skipped**.
- Root `verify-*.cjs` scripts: **60 passed, 0 failed**.
- New Phase 13 toolchain tests: **6/6 passed** (included in the focused suite).
- Go patch helper Node syntax check: passed.
- Go bridge build script `bash -n`: passed.
- Existing checked-in native binaries remain unchanged from Phase 12 and are rechecked by the focused suite.
- Final source ZIP integrity: checked during packaging.

## Validation boundary

No Go toolchain download/build, AntiGem bridge rebuild, NDK/CMake build, Gradle configuration/build, APK/AAB packaging, emulator test, or physical-device test was performed. The environment has no Gradle executable/wrapper, Android SDK/NDK, `adb`, or ARM64 Go build toolchain. The results are source-level and synthetic-ELF verification only.

## Changed files

- Modified: `scripts/build-antigem-opencode-android.sh`
- Added: `scripts/patch-go-faccessat2.js`
- Added: `codespace-core-3.18.4/tests/phase13-android-toolchain-provenance.test.js`

No files deleted.

## External references

- Go release history: https://go.dev/doc/devel/release
- Go official downloads/checksums: https://go.dev/dl/
- Android NDK downloads: https://developer.android.com/ndk/downloads
- Android NDK r30 changelog: https://github.com/android/ndk/wiki/Changelog-r30
- GNU Bash official archive: https://ftp.gnu.org/pub/gnu/bash/
