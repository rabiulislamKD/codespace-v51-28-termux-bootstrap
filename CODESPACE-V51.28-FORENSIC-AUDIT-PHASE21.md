# CodeSpace v51.28 — Forensic Audit Phase 21

**Date:** 2026-12-07  
**Baseline:** `CodeSpace-Android-v51.28-Audit-Phase20.zip`  
**Scope:** AI-operated multi-file workspace edits, stale-content protection, batch integrity, rollback and undo-history consistency.

## Executive summary

Phase 21 hardens the existing `multi_edit` capability used by CodeSpace's AI agent. It does not add manual testing screens, buttons, endpoints, or other user-facing test features.

The main defect was in the connected agent-server's batch-edit path: requests larger than 50 edits were silently sliced to the first 50, duplicate paths could appear more than once in a batch, the operation did not honor an AI-provided source snapshot, and undo history was written before the entire batch had succeeded. The server also did not re-check all target files after the asynchronous checkpoint step.

## Changes

### `codespace-core-3.18.4/agent-server.js`

- Rejects missing/invalid edit arrays and batches larger than 50; no silent truncation.
- Rejects duplicate file targets after path resolution, including normalized aliases such as `file.txt` and `./file.txt`.
- Requires each edit to provide exactly one of `content` or `old_text` and validates text types rather than coercing arbitrary values to strings.
- Supports `expected_content`; the exact previously-read source text must still match before planning continues.
- Re-reads every target after the asynchronous checkpoint step and before the first write. Any changed, missing, unreadable, non-file, or newly oversized target aborts the whole batch before writing.
- Keeps the serialization lock around the complete mutation path.
- Registers each started write before attempting the atomic replacement, then restores started files in reverse order and verifies restoration after any write failure.
- Reports incomplete rollback paths in the thrown error rather than implying that restoration always succeeded.
- Commits per-file undo history only after every file has been written and verified. Failed/rolled-back batches no longer leave undo entries for changes that did not persist.
- Returns the count of actually changed files and explicit `verified: true` after the full batch verifies.

### `codespace-core-3.18.4/src-js/08-tools.js`

- Updated the AI `multi_edit` contract to state the 1–50 distinct-file limit, duplicate-path rejection, exact `expected_content` snapshot use, post-checkpoint revalidation, rollback behavior, and history commit semantics.
- Added `minItems`, `maxItems`, and the optional `expected_content` schema field.

### Generated Android/desktop assets

- Rebuilt the ordered browser bundle from `src-js/manifest.json`.
- Synchronized the canonical `08-tools.js` module into Android assets.
- Desktop and Android `app.js` bundles are byte-identical.

### Regression source

Added `codespace-core-3.18.4/tests/phase21-ai-multifile-transaction.test.js` with seven focused checks covering over-limit rejection, duplicate aliases, stale AI context, checkpoint-time external changes, successful multi-file commit, rollback without ghost undo history, and the AI tool contract.

## Independent second review

A fresh comparison of the Phase 20 baseline and Phase 21 working tree shows only the expected paths changed:

- `codespace-core-3.18.4/agent-server.js`
- `codespace-core-3.18.4/src-js/08-tools.js`
- `app/src/main/assets/codespace-web/js/08-tools.js`
- `codespace-core-3.18.4/js/app.js`
- `app/src/main/assets/codespace-web/js/app.js`
- `codespace-core-3.18.4/tests/phase21-ai-multifile-transaction.test.js`

Second review specifically verified that:

1. More than 50 edits are rejected before permission/write activity rather than silently truncated.
2. Duplicate aliases are rejected before any file mutation.
3. A stale `expected_content` value cannot overwrite newer file content.
4. A file changed during asynchronous checkpoint creation aborts the batch before the first write.
5. A second-write failure restores the first file and does not create undo-history records.
6. Undo history is added only after all writes verify.
7. The canonical AI tool schema and Android mirrored module remain synchronized.

No Kotlin, native binary, Gradle, dependency, or Android permission implementation changed.

## Verification results

| Verification | Result |
|---|---:|
| Phase 21 focused regression tests | **7/7 pass** |
| Cross-phase selected workspace/task/native regression suite | **173/173 pass** |
| Root `verify-*.cjs` scripts | **60/60 pass** |
| JavaScript syntax checks | **Pass** |
| Ordered browser bundle build | **Pass** |
| Desktop/Android `app.js` parity | **Identical** |
| Canonical/Android `08-tools.js` parity | **Identical** |
| ZIP integrity | **Pass** |

The 173-test selection includes Phase 17–21 task/workspace coverage, Phase 20 workspace metadata and listing reliability, Phase 26 native permission/workspace transaction checks, LSP workspace-edit integration, checkpoint/write integration, workspace initialization and workspace explorer cache regression tests.

## Limitations / not verified

- No Android SDK/Gradle/ADB toolchain is available in this environment. Full Android Kotlin compilation, Gradle build, APK/AAB generation, installation, and real-device validation were not performed.
- The connected agent-server batch path was exercised using isolated host-side filesystem harnesses. The Android Local/SAF transaction implementation was regression-checked through existing Java harnesses and source-level checks; no live Android SAF provider was exercised in this session.
- External processes can still modify a file in the tiny interval between final revalidation and an individual atomic replacement; the server serializes CodeSpace mutations but cannot lock arbitrary external editors/processes. `expected_content` and post-checkpoint revalidation substantially narrow this window; this is not a cross-process filesystem transaction.
- No claim of production readiness is made on the basis of source tests alone.

## Outcome

Phase 21 makes the existing AI multi-file editing operation more predictable: the AI cannot accidentally lose edits through server-side truncation, apply multiple entries to one target ambiguously, overwrite stale source context, or leave undo-history records for a failed batch. The existing permission, approval, checkpoint, workspace-jail, and native Android transaction boundaries remain in place. No manual test feature was added.
