# CodeSpace v51.28 — Forensic Audit, Phase 2

## Scope and status

This phase continues the retrospective audit of the supplied `CodeSpace-Android-GitHub-Extension-Fallback-v51.28.zip`. It fixes stale or incorrect regression assertions and strengthens source-level verification. It does **not** complete the full application audit, and it does not modify Android runtime implementation files.

## Phase 1 failures: verified causes and disposition

| Earlier failing check | Verified cause | Phase 2 action |
|---|---|---|
| Phase 13 environment handling | The test expected an obsolete `envEntries.filterNot { ... }.forEach { environment()[...] = ... }` implementation. Current code instead constructs a fresh child environment, merges only validated entries, then calls `AndroidChildProcessEnvironment.configure()`. | Updated assertions to verify the fresh base environment, validated-entry merge, and inherited-environment clearing. |
| Phase 13 terminal UI / approval | The broad `requestLocalApproval(...auto...)` regex matched ordinary MCP server description text containing “automatically”; it did not identify an auto-approval call. | Replaced the false-positive search with checks of the real permission policy and verified terminal start, command execution, and signal operations request approval before process actions. |
| Phase 15 self-test route | The test required two route strings to be adjacent. A separate security self-test route had been inserted between them, while the actual route registrations remained present. | Test now checks each route independently and confirms the shared dispatcher. |
| Phase 16 release metadata | The acceptance test was pinned to `v51.17` although the supplied app is `v51.28`. | Added a shared release metadata parser/validator and switched stale assertions to it. |
| Phase 16 child-process suite | This was a cascading failure: its child Phase 15 suite failed on the stale route-adjacency assertion. | Route test corrected; child suite passes. |
| Phase 26 UI/resource fixture | The two `07-extras.css` copies had changed since the old hash fixture. The canonical and Android copies are byte-identical. | Reviewed the current CSS additions, updated only those two pinned hashes, documented the baseline advance, and added a byte-for-byte mirror assertion. Both CSS copies parse successfully. |
| CDP UI-thread/target selection | The test expected an older arbitrary first-target fallback. Current implementation deliberately rejects ambiguous targets and only falls back when there is exactly one candidate and no preferred URL. | Test now asserts the fail-closed target policy, bounded CDP drain, and the actual async JS bridge → bounded native executor → diagnostics call path. |
| LSP release metadata | The test was pinned to `v51.21`, not the supplied `v51.28` package. | Switched to the shared release metadata validator. |

## Release metadata validation

Current `app/build.gradle` declares:

- `versionCode`: `31898`
- `versionName`: `3.19.1-android-v51.28`

Added `tools/verify-android-release.cjs`. It parses the Gradle declarations and validates the known v51 mapping (`versionCode = 31870 + patch`). It fails closed for malformed metadata, mismatched code/name pairs, and an unreviewed release family such as v52. Thirteen root-level verifier scripts now use this single policy instead of hard-coded v51.25 assertions.

Added `codespace-core-3.18.4/tests/android-release-metadata.test.js` covering the current Gradle declaration, correct and incorrect v51 pairs, malformed values, and unknown release families.

## Verification results

| Verification | Result |
|---|---:|
| Full Node test suite (`node --test --test-force-exit tests/*.test.js`) | **762 total: 760 passed, 0 failed, 2 skipped** |
| Root-level `verify-*.cjs` scripts | **60/60 passed** |
| Focused Phase 13/15/16/26, CDP and LSP regression suites | **121 passed, 0 failed, 1 skipped** in the focused run |
| Canonical JS modules vs Android asset copies | **35/35 byte-identical** |
| Generated desktop JS bundle vs Android JS bundle | **Byte-identical, 1,117,416 bytes each** |
| Canonical `07-extras.css` vs Android asset mirror | **Byte-identical** |
| CSS parser check | **Both files parsed successfully; 440 top-level nodes each** |
| Original ZIP integrity | Passed before editing; source files compared against the original archive after editing |

The two skipped Node tests require an ARM64 Android runtime for live bridge smoke tests. Their static ELF/provenance checks still run. The CSS parser check used the environment's installed PostCSS parser; PostCSS was not added as an application dependency.

## Independent second review

- The environment test now matches the actual implementation and checks inherited-environment clearing; no weaker secret or reserved-variable assertion was introduced.
- The approval test now checks the permission-mode policy and verifies that terminal start/run/signal approvals precede the corresponding process operation. The explicit user-selected `all` mode remains supported; “hidden approval” is not conflated with that documented setting.
- Phase 15 dispatch validation no longer depends on source-list adjacency.
- Release metadata checks are centralized, deterministic, tested with mismatch cases, and fail closed for unknown release families.
- The Phase 26 CSS baseline was advanced only for the two changed mirrored files; both copies match exactly and parse.
- The CDP test reflects the implemented exact-target/fail-closed behavior and verifies bounded asynchronous dispatch, rather than asserting the obsolete first-target fallback.
- The full Node suite and all 60 root verifiers were rerun after the changes and passed.

## Change boundary

Compared byte-for-byte with the original v51.28 ZIP:

- **21 existing files modified** (tests, root verification scripts, and the Phase 26 hash fixture)
- **2 files added** (the release metadata helper and its regression test)
- **0 files deleted**
- **0 Android runtime implementation files changed**

This phase is therefore regression-test and verification hardening, not an Android feature fix or APK optimization release. No source-code dead-code deletion was attempted.

## Still pending in the full audit

1. Complete JS-to-Kotlin route inventory and trace every Android-owned route to its actual implementation.
2. Review permissions, approvals, workspace path boundaries, process lifecycle, cancellation, and secret handling across all route families.
3. Build a static reference graph for JS modules, Android assets, manifest entries, reflection/dynamic-loading paths, and generated bundles before deciding whether any code is truly dead.
4. Continue the Android-runtime performance review: UI-thread work, executor bounds, queue pressure, memory retention, streaming, indexing, and terminal/LSP lifecycle.
5. Perform Gradle/Kotlin Android build, APK install, and physical-device acceptance tests when an Android SDK/device is available.

## Validation limitations

The current environment does not provide a usable Gradle wrapper/Gradle executable, Android SDK `android.jar`, or `adb`. Consequently, this phase does not claim Kotlin Android compilation, APK build, emulator validation, or physical-device validation. Passing Node tests and source verifiers are not substitutes for those checks.
