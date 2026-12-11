# CodeSpace v51.28 — Forensic Audit Phase 12

**Date:** 2026-12-07  
**Baseline:** `CodeSpace-Android-v51.28-Audit-Phase11.zip`

## Result

Phase 12 completed a source-level native dependency integrity audit. The principal confirmed defect was three checked-in ARM64 ELF binaries retaining an absolute developer-specific Termux/NDK RUNPATH. Those values were normalized to `$ORIGIN` and verified with `readelf`.

A second gap was found in the final APK gate: it relied on section-header metadata for dependency and RUNPATH inspection. The gate now parses `PT_DYNAMIC` and maps `DT_STRTAB` through `PT_LOAD`, allowing it to inspect stripped binaries without section headers. Unparseable metadata now fails the check rather than being silently skipped.

The GNU Bash 5.2.37 source archive moved from MD5-only verification to SHA-256 verification, and the outdated root verifier was updated accordingly.

## Fixes

1. Removed the absolute `/data/data/com.tom.rv2ide/.../ndk/27.2.12479018/...` RUNPATH from `libcodespace-node-runner.so`, `libcodespace_node.so` and the legacy `libcodespace_pty.so`.
2. Configured CMake, direct NDK PTY and Termux PTY build paths to emit relocatable `$ORIGIN` RUNPATH values; added Gradle acceptance checks.
3. Strengthened final APK verification: all `.so` files and the generated ARM64 Bash executable are checked for 16 KB ELF layout and relocatable dynamic paths; final packaging is ARM64-only; exactly one `libc++_shared.so` and one `libnode.so` provider are required; first-party and Node/C++ runtime native dependency closure is checked; uncompressed native libraries invoke `zipalign -P 16`.
4. Changed Bash source archive verification from MD5 to a pinned SHA-256 and updated `verify-android-bash-runtime.cjs`.
5. Added Phase 12 tests for binary hashes/metadata, RUNPATH policy, provider duplication, Node/Go/Bash/Chaquopy pins, APK dependency closure and sectionless ELF dynamic-table parsing.

## Verified results

- Focused tests: **122 passed, 0 failed, 0 skipped**.
- Root verification scripts: **60 passed, 0 failed**.
- Phase 12 native dependency tests: **10/10 passed**.
- Checked-in native ELF: **5/5** ARM64 and 16 KB load alignment checks passed.
- Absolute developer RUNPATH removed from all three affected binaries.
- Bash shell syntax check passed.
- ZIP integrity check passed.

## Important outstanding items

- The checked-in `libc++_shared.so` identifies as NDK `r27-beta1`, whereas the project pins NDK `27.2.12479018`. This is a provenance difference requiring an exact-toolchain rebuild/comparison; this audit did not establish an ABI failure.
  - **Phase 14 clarification:** the same `r27-beta1` / Android build ID `11883388` note has been reported for the official NDK r27c package. This note alone is not evidence that the checked-in runtime came from the wrong toolchain. The exact official archive bytes have not yet been compared, so the binary remains pinned and must not be replaced without ABI/runtime validation.
- Go bridge build script pins Go 1.26.5 while Go 1.27.4 is available. The newer release has security fixes; a bridge rebuild is deferred because the project patches the Go toolchain for Android seccomp and the generated bridge must be revalidated.
- Bash 5.2.37 remains pinned while current distribution package data lists Bash 5.3.20. This phase improves source archive integrity but does not change Bash versions without a working Android build/runtime validation path.
- Node Mobile's archive and `libnode.so`, Chaquopy's Python runtime/wheels, generated Bash and newly built PTY binaries were not available for direct inspection in the source ZIP. The new final APK gate will inspect them when an APK is built.

## Validation boundary

No Gradle configuration, Android build, APK/AAB output, emulator test or physical-device test was performed. The environment did not contain Gradle, an Android SDK/NDK or `adb`. The results above are source-level and checked-in-binary validations only.

For the full binary inventory, build provenance, checksums and component review, see `ANDROID-NATIVE-DEPENDENCY-MANIFEST-PHASE12.md`.
