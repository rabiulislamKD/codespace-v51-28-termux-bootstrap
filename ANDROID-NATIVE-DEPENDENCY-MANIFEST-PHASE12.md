# CodeSpace Android Native Dependency Manifest — Phase 12

**Baseline:** CodeSpace v51.28, Phase 11 source ZIP  
**Audit date:** 2026-12-07  
**Scope:** checked-in ARM64 ELF inputs, native dependency metadata, build provenance pins, relocation paths, and final APK verification coverage.

## Checked-in native ELF inventory

All five checked-in ELF files are ELF64, little-endian, AArch64, and `ET_DYN`. The five files passed the existing 16 KB `PT_LOAD` alignment and GNU_RELRO checks. SHA-256 values below are measured from the Phase 12 working tree.

| Artifact | Size (bytes) | SHA-256 | `DT_NEEDED` | `DT_RPATH` / `DT_RUNPATH` | `PT_INTERP` |
|---|---:|---|---|---|---|
| `app/src/main/jniLibs/arm64-v8a/libc++_shared.so` | 1,794,776 | `f9992c4ba6b7c5a716e3a202fceb1ce029d6a2b0605838ac6b3219f489dd7970` | `libc.so`, `libm.so`, `libdl.so` | none | none |
| `app/src/main/jniLibs/arm64-v8a/libcodespace-node-runner.so` | 5,864 | `63959a463c7e9336a7c2569de0a5e7437f4932e610015af370c3c4c7f6eba633` | `libnode.so`, `liblog.so`, `libandroid.so`, `libc++_shared.so`, `libdl.so`, `libc.so` | `$ORIGIN` | `/system/bin/linker64` |
| `app/src/main/jniLibs/arm64-v8a/libcodespace_node.so` | 62,248 | `6afdac1081aeb18df030092a1fa23218f49807f805ea5f1fb9036dcbb463118c` | `libnode.so`, `liblog.so`, `libandroid.so`, `libc++_shared.so`, `libdl.so`, `libc.so` | `$ORIGIN` | none |
| `app/src/main/jniLibs/arm64-v8a/libcodespace_pty.so` | 65,784 | `e47d8cc780f4d36a2fc10ccc93e04299fd748a1ba9dbb9c93c2c468641a6f7b8` | `liblog.so`, `libandroid.so`, `libc++_shared.so`, `libdl.so`, `libc.so` | `$ORIGIN` | none |
| `app/src/main/assets/antigem-opencode/libcodespace_opencode_bridge.so` | 14,352,680 | `1729db4afb39247c9d37010bba5df7398d183c092b4bd7d09036ba24f1ed9014` | none | none | `/system/bin/linker64` |

### Artifact interpretation

- `libcodespace-node-runner.so` is an AArch64 PIE executable deliberately stored with a `.so` suffix for JNI native-library extraction. It is not a conventional JNI shared library; the app executes it through Android's linker.
- `libcodespace_pty.so` in the checked-in source tree is a **legacy fallback**. It still needs `libc++_shared.so`, and the build contract deliberately rejects this dependency for the active interactive PTY. Without an NDK-built or accepted Termux PTY artifact, the legacy binary is only retained for the cleanup fallback; interactive PTY is reported unavailable.
- The Go AntiGem bridge is a PIE executable with the Android linker interpreter and no `DT_NEEDED` entries in its dynamic table. Its build script pins upstream source commit `3cd7110bc25ecb3e7479f7f17800de6fc9cf0eed`, Go 1.26.5 and the expected output SHA-256. The checked-in output matches the pinned output digest.
- Only one checked-in `libc++_shared.so` provider exists under `app/src/main` for the ARM64 app ABI.

## Findings and changes

### 1. Removed build-host paths from three native binaries

Before Phase 12, three checked-in binaries retained an absolute `RUNPATH` into a developer's Termux/AndroidIDE NDK sysroot under `/data/data/com.tom.rv2ide/.../ndk/27.2.12479018/...`. This path cannot be relied upon on another installation and leaked build-machine layout into the ELF metadata.

The `DT_RUNPATH` values were safely rewritten in place to `$ORIGIN` for:

- `libcodespace-node-runner.so`
- `libcodespace_node.so`
- legacy `libcodespace_pty.so`

The resulting ELF files were re-read using `readelf -d`; the path is exactly `$ORIGIN`. A byte scan confirms the old `/data/data/com.tom.rv2ide/` path no longer remains in any of the five checked-in ELF files. The binary payload, program headers and 16 KB load-segment alignment were retained.

### 2. Future native builds now emit relocatable RUNPATHs

- CMake uses origin-relative build/install RPATH settings and disables link-path RPATH injection.
- Direct Gradle NDK PTY compilation adds `-Wl,-rpath,$ORIGIN`.
- The Termux PTY build adds the literal `$ORIGIN` RUNPATH and rejects a non-relocatable value after compilation.
- Gradle's native ELF acceptance checks reject absolute or other non-origin-relative RPATH/RUNPATH entries.

### 3. Final APK verification now checks dependency integrity

The final APK verifier now checks the delivered artifact after AGP packaging, not just generated source inputs. It:

- inspects every packaged `.so` and the generated ARM64 Bash executable;
- checks 16 KB ELF `PT_LOAD` alignment;
- parses dynamic entries through `PT_DYNAMIC` and maps `DT_STRTAB` through `PT_LOAD`, so stripped shared objects without section-header tables are still inspected;
- fails closed if native dynamic metadata cannot be parsed;
- rejects absolute/non-relocatable RPATH/RUNPATH entries;
- enforces the ARM64-only packaging policy;
- requires exactly one packaged `libc++_shared.so` and exactly one packaged `libnode.so` provider;
- verifies the `DT_NEEDED` closure of first-party Node/PTY libraries and their packaged Node/C++ runtime providers against packaged libraries and Android system libraries; and
- runs Android Build Tools `zipalign -c -P 16 -v 4` when native libraries are stored uncompressed in the APK.

The source-level tests include a sectionless ELF fixture to verify that `PT_DYNAMIC` dependency and RUNPATH parsing does not depend on ELF section headers.

### 4. Bash source archive verification upgraded from MD5 to SHA-256

`scripts/build-bash-android.sh` now pins Bash 5.2.37's source archive SHA-256:

`9599b22ecd1d5787ad7d3b7bf0c59f312b3396d1e281175dd1f8a4014da621ff`

The download is checked while still named `.part`, then atomically renamed into place. GNU `sha256sum` and BSD/macOS `shasum -a 256` are supported. The older MD5-only source archive verification has been removed. The SHA-256 value is the one recorded by Buildroot after checking GNU's published Bash source PGP signature.

## Dependency/version review

| Component | CodeSpace pin | Current review | Phase 12 decision |
|---|---|---|---|
| Node Mobile | `24.22.1-0`, archive SHA-256 pinned in Gradle | Latest Node 24 LTS mobile release line located in the source release page | Keep. Actual `libnode.so` is not checked into the source ZIP; final APK gate will inspect it after Gradle download/package. |
| Chaquopy | `17.2.0`, Python `3.13` | Chaquopy 17.2.0 is current; its docs list AGP 7.3–9.5 support, which includes this project's AGP 8.7.3 | Keep. Native Python libraries are resolved/generated at build time and are absent from this source ZIP. |
| Android NDK | `27.2.12479018` | Phase 9 already adds explicit 16 KB linker flags; NDK r30 is a newer stable LTS line | Keep for now. No build environment is available to validate an NDK migration. |
| Go bridge toolchain | Go `1.26.5` | Go `1.27.4` release notes list security fixes to cgo, the Go command, compiler, linker and net/http | Record upgrade/rebuild review for a later phase. The custom Android seccomp patch and pinned bridge output require a regenerated binary and runtime validation. |
| GNU Bash | `5.2.37` | Current distribution package data lists Bash `5.3.20` | Keep for now; upgrade needs an NDK cross-build and runtime regression validation. Source archive integrity is strengthened in this phase. |
| C++ shared runtime | Checked-in `libc++_shared.so` Android ident note is `r27-beta1`, build ID `11883388` | Project Gradle pin is NDK `27.2.12479018` (r27c) | This fingerprint matches an upstream-reported r27c package anomaly; the note alone does not prove wrong provenance or ABI incompatibility. Exact official archive-byte comparison and device validation remain open. Do not replace without that validation. |

## External build-time inputs not available for direct binary inspection

The following are not present as built native binaries in the Phase 11 source ZIP:

- Node Mobile's downloaded runtime archive and its extracted `libnode.so`;
- Chaquopy's generated Python runtime and native wheels;
- the NDK-generated Bash executable; and
- any newly generated interactive PTY binary from the current NDK/Termux compiler.

Their pins and final packaging checks are verified at source level, but the binaries themselves remain unverified in this environment until the APK build produces them.

## Files changed

- `app/build.gradle`
- `app/src/main/cpp/CMakeLists.txt`
- `app/src/main/java/com/codespace/android/AndroidTermuxNativePtyBuilder.kt`
- `scripts/build-bash-android.sh`
- `verify-android-bash-runtime.cjs`
- `codespace-core-3.18.4/tests/phase9-android-16kb-elf-alignment.test.js`
- `codespace-core-3.18.4/tests/phase12-android-native-dependency-integrity.test.js` (new)

No unrelated UI, feature or JavaScript runtime behavior was changed. No source file was deleted.

## Verification

- Focused regression suites covering Phases 5, 7, 8, 9, 10, 11, 12 and AntiGem reliability/native permission: **122/122 passed**.
- Root `verify-*.cjs` scripts: **60/60 passed**.
- New Phase 12 native dependency tests: **10/10 passed** (included in focused suite).
- All five checked-in ELF files: ARM64 identity and 16 KB `PT_LOAD` alignment passed; `readelf` metadata agrees with the program-header dynamic parser.
- All three rewritten ELF files: `$ORIGIN` RUNPATH verified; no previous absolute developer path remained.
- `bash -n scripts/build-bash-android.sh`: passed.
- Final ZIP integrity: checked during packaging.

**Not performed:** Gradle configuration/build, `assembleDebug`/`assembleRelease`, APK/AAB packaging, actual execution of the final APK verifier against a built APK, Android emulator or physical-device tests. This environment has no Gradle executable/wrapper, Android SDK/NDK or `adb`.
