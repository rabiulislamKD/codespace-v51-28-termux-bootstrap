# CodeSpace v51.28 — Forensic Audit / Phase 11

**Baseline:** `CodeSpace-Android-v51.28-Audit-Phase10.zip`  
**Scope:** Android runtime assumptions related to 4 KB / 16 KB memory pages, page-aligned memory mappings, native runtime code, and regression prevention.  
**Result:** No first-party Android runtime code in the reviewed source scope uses a page-sensitive memory-mapping API or fixed 4 KB page arithmetic. Added a regression test that will flag such assumptions in future changes. No production runtime source was changed because no confirmed defect was found in this scope.

## Executive summary

The Phase 11 review covered **47 Android-owned C/C++/Java/Kotlin source files (approximately 22,990 lines)** under `app/src/main`, along with the native build scripts and the Gradle ELF verification paths.

No first-party code use was found for:

- `mmap`, `munmap`, `mprotect`, `msync`, `madvise`, `mlock`, `memfd_create`, `ashmem_create_region`, or `shm_open`;
- Java NIO `FileChannel.map` or `MappedByteBuffer`;
- `PAGE_SIZE`, `PAGE_MASK`, or `PAGE_SHIFT` as runtime page-size assumptions;
- fixed 4 KB page rounding/masking such as `address & ~0xfff`, `address & ~(4096 - 1)`, or page-index shifts by 12.

The app's native PTY implementation uses `forkpty`, `ioctl`, process management, and ordinary allocation/string APIs; it does not implement its own virtual-memory mapping or page-offset calculations. Kotlin/Java runtime code likewise does not directly map files or memory.

## 4096 values were not page-size defects

The source does contain the integer `4096`, but the inspected uses are ordinary application limits or transfer sizes rather than assumptions about the operating system's memory page size. Examples include:

- PTY path length and Node argument/environment-value bounds;
- request URL, Git credential/config, and environment-value limits;
- fixed-size read buffers and UI image-dimension caps;
- minimum file-size sanity checks for a generated PTY ELF artifact;
- bounded reads from the extension marketplace.

These values are intentionally left unchanged. Replacing these limits with `16384` would change application behavior without improving 16 KB page compatibility.

The `0xffff` masks in `UWBWebSocketFrameCodec.java` are WebSocket 16-bit protocol-length handling, not page masks. The `0x10000` value in `scripts/build-antigem-opencode-android.sh` is the first ELF LOAD segment's virtual-address base used to translate a symbol virtual address to a file offset; it is not a 4 KB/16 KB page size.

## Native and dependency boundaries

### First-party native code

The in-repository native implementation consists of the PTY JNI layer and Node JNI/runner glue. No direct mapping API or fixed page-size arithmetic was found in these source files. The PTY implementation relies on Bionic/libc for `forkpty` behavior rather than implementing page-level mapping itself.

### Native build paths

The previously introduced Phase 9/10 controls remain in place:

- NDK r27 PTY and Bash rebuild paths explicitly pass 16 KB `max-page-size` and `common-page-size` linker flags;
- CMake-built native targets carry the same linker options;
- the Gradle pre-build ELF gate checks candidate native binaries;
- the Phase 10 post-package gate scans the final APK's packaged `.so` entries and optional Bash executable, and checks ZIP alignment if native libraries are stored uncompressed.

The AntiGem bridge build script's `0x10000` ELF-base calculation was reviewed and is not a page-size alignment calculation.

### Prebuilt dependency limitation

The Node Mobile runtime archive is fetched at build time, and Chaquopy supplies prebuilt Python runtime libraries. Their complete upstream implementation source was not present in this ZIP, so this review cannot prove that those dependencies contain no internal page assumptions. Phase 10's ELF checks can validate packaged ELF segment alignment, but they do not replace execution tests. The generated Node/Python libraries also were not available as built artifacts in this environment.

## Regression guard added

Added:

`codespace-core-3.18.4/tests/phase11-android-runtime-page-size-assumptions.test.js`

The test scans Android-owned C/C++/Java/Kotlin source files and:

1. Detects direct virtual-memory mapping APIs and requires a real runtime page-size query (`getpagesize()` or `sysconf(_SC_PAGESIZE/_SC_PAGE_SIZE)`) in the same source file.
2. Flags page-size macros/symbols without a runtime page-size query.
3. Detects common fixed 4 KB page rounding, masks, and 12-bit page shifts.
4. Distinguishes harmless 4096-byte buffers and path limits from OS page-size assumptions.
5. Includes negative fixtures proving that `sysconf(_SC_OPEN_MAX)` does **not** count as a page-size query, and that hardcoded 4 KB rounding/shift expressions are rejected.

The detector intentionally does not treat every occurrence of `4096` as a defect. This prevents valid buffer, file-size, and input limits from becoming false positives.

## Second review

After implementing the regression guard, a separate review found and fixed a detection weakness: an unrelated `sysconf(_SC_OPEN_MAX)` call could previously have satisfied the generic `sysconf()` check. The guard now recognizes only `getpagesize()` or `sysconf()` with `_SC_PAGESIZE` / `_SC_PAGE_SIZE`. Additional negative fixtures cover unrelated `sysconf`, hardcoded `(4096 - 1)` rounding, and `1 << 12` page shifts.

The final detector and test cases were rerun after this correction. No production runtime code changes or duplicate memory/page-size helpers were introduced.

## Verification results

| Check | Result |
|---|---:|
| Phase 5/7/8/9/10 + Phase 11 + UWB hardening + Phase 26 focused regression suite | **103/103 passed** |
| Phase 11-specific tests | **3/3 passed** |
| Root `verify-*.cjs` scripts | **60/60 passed** |
| Static first-party page-sensitive API scan | No direct mapping APIs found |
| Fixed 4 KB page arithmetic regression scan | Passed; no findings |
| ZIP source baseline comparison | One new test file and this report; no production source changes |
| Gradle configuration / `assembleDebug` / `assembleRelease` | **Not run** — Android SDK/NDK and Gradle wrapper/executable unavailable |
| APK/AAB build and final APK verifier against a newly built artifact | Not run |
| Node Mobile / Chaquopy built runtime inspection | Not available in this environment |
| 4 KB / 16 KB Android device or emulator runtime tests | Not run; `adb` unavailable |

The 60 root verifiers were rerun in two batches after a shell execution time limit interrupted the first batch: 47 completed successfully in the first batch, and the remaining 13 each completed successfully when run separately. No verifier failure was observed.

## Changed files versus Phase 10

- `codespace-core-3.18.4/tests/phase11-android-runtime-page-size-assumptions.test.js` — new static regression guard and synthetic negative fixtures.
- `CODESPACE-V51.28-FORENSIC-AUDIT-PHASE11.md` — this report.
- No production Kotlin, Java, C/C++, JavaScript, Gradle, CMake, dependency version, UI, or runtime source was changed.
- No file was deleted.

## Remaining validation

1. Build Debug and Release APKs on a complete Android build host, then confirm the Phase 10 final APK verifier inspects every packaged native library and Bash executable.
2. Inspect the downloaded Node Mobile `libnode.so` and Chaquopy-provided native libraries from the actual build output.
3. Build an AAB and verify the bundle's 16 KB page-alignment configuration.
4. Test the real application on 4 KB and 16 KB Android environments, exercising Python startup, Node runtime/Inspector, PTY terminal, Bash fallback, and the AntiGem bridge.
5. Keep NDK r27 pinned until the above matrix passes; only then evaluate the NDK r30 migration.

**Release status:** First-party Android source review and regression guard are complete. Native prebuilt dependency internals, full APK/AAB packaging, and real-device runtime compatibility remain unverified.
