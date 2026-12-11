const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const source = fs.readFileSync(path.join(root, 'app/src/main/java/com/codespace/android/MainActivity.kt'), 'utf8');
const bridgeSource = fs.readFileSync(path.join(root, 'codespace-core-3.18.4/src-js/09-browser-bridge.js'), 'utf8');
const toolsSource = fs.readFileSync(path.join(root, 'codespace-core-3.18.4/src-js/08-tools.js'), 'utf8');
const androidBridgeMirror = fs.readFileSync(path.join(root, 'app/src/main/assets/codespace-web/js/09-browser-bridge.js'), 'utf8');
const androidBundle = fs.readFileSync(path.join(root, 'app/src/main/assets/codespace-web/js/app.js'), 'utf8');
const snapshotStart = source.indexOf('    private fun localTaskPersistenceSnapshot(task: JSONObject): JSONObject {');
const saveStart = source.indexOf('    private fun localTaskSave() {', snapshotStart);
const readStart = source.indexOf('    private fun localTaskReadPayload()', saveStart);
const loadStart = source.indexOf('    private fun localTaskLoad()', readStart);
const listStart = source.indexOf('    private fun localTaskList()', loadStart);
const retryStart = source.indexOf('    private fun localTaskRetry(', listStart);
const snapshotMethod = source.slice(snapshotStart, saveStart);
const saveMethod = source.slice(saveStart, readStart);
const readMethod = source.slice(readStart, loadStart);
const loadMethod = source.slice(loadStart, listStart);
const listMethod = source.slice(listStart, retryStart);
const taskListBranchStart = bridgeSource.indexOf("    case 'task_list': {");
const taskListBranchEnd = bridgeSource.indexOf("    case 'task_cancel': {", taskListBranchStart);
const taskListBranch = bridgeSource.slice(taskListBranchStart, taskListBranchEnd);

test('task history uses Android AtomicFile instead of direct destructive overwrite', () => {
  assert.match(source, /private val localTaskAtomicFile by lazy \{ android\.util\.AtomicFile\(localTaskFile\) \}/);
  assert.match(saveMethod, /localTaskAtomicFile\.startWrite\(\)/);
  assert.match(saveMethod, /localTaskAtomicFile\.finishWrite\(stream\)/);
  assert.match(saveMethod, /localTaskAtomicFile\.failWrite\(stream\)/);
  assert.doesNotMatch(saveMethod, /localTaskFile\.writeText/);
});

test('task history writes flush and sync bytes before atomic commit', () => {
  const flushAt = saveMethod.indexOf('stream.flush()');
  const syncAt = saveMethod.indexOf('stream.fd.sync()');
  const finishAt = saveMethod.indexOf('localTaskAtomicFile.finishWrite(stream)');
  assert.ok(flushAt >= 0 && syncAt > flushAt && finishAt > syncAt);
});

test('task snapshots are copied while holding each task monitor', () => {
  assert.match(snapshotMethod, /synchronized\(task\)\s*\{\s*JSONObject\(task\.toString\(\)\)/);
  assert.match(saveMethod, /localTaskPersistenceSnapshot\(it\)/);
  assert.match(listMethod, /synchronized\(task\)\s*\{\s*JSONObject\(task\.toString\(\)\)/);
});

test('task history records and total payload remain below the bounded persistence budget', () => {
  assert.match(source, /localTaskMaxHistoryBytes = 1_800_000/);
  assert.match(source, /localTaskMaxRecordBytes = 32_000/);
  assert.match(snapshotMethod, /outputTruncated/);
  assert.match(snapshotMethod, /outputOriginalChars/);
  assert.match(snapshotMethod, /resultOmitted/);
  assert.match(saveMethod, /recordBytes > localTaskMaxRecordBytes/);
  assert.match(saveMethod, /usedBytes \+ recordBytes \+ 1 > localTaskMaxHistoryBytes/);
  assert.match(saveMethod, /payload\.size <= localTaskMaxHistoryBytes/);
});

test('task history reads are bounded and AtomicFile restores recoverable backup state', () => {
  assert.match(readMethod, /localTaskAtomicFile\.openRead\(\)/);
  assert.match(readMethod, /total <= 2_000_000/);
  assert.match(readMethod, /ByteArrayOutputStream/);
});

test('corrupt task history is quarantined before a fresh history is written', () => {
  assert.match(source, /tasks\.corrupt-\$suffix\.json/);
  assert.match(source, /localTaskFile\.renameTo\(quarantine\)/);
  assert.match(loadMethod, /localTaskQuarantineUnreadableFile\(\)/);
  assert.match(loadMethod, /localTaskPersistenceState = "recovered_corrupt"/);
  assert.match(loadMethod, /localTaskPersistenceState = "corrupt"/);
  assert.match(saveMethod, /localTaskPersistenceState != "corrupt"/);
});

test('unreadable history is not silently treated as an empty task list', () => {
  assert.match(loadMethod, /localTaskPersistenceWarning = \(e\.message/);
  assert.match(listMethod, /\.put\("state", localTaskPersistenceState\)/);
  assert.match(listMethod, /\.put\("warning",/);
});

test('partially malformed histories are preserved before invalid records are skipped', () => {
  assert.match(loadMethod, /val quarantineName = localTaskQuarantineUnreadableFile\(\)/);
  assert.match(loadMethod, /invalid task record\(s\) found; original history could not be safely preserved/);
  assert.match(loadMethod, /invalid task record\(s\) were skipped; original history preserved as/);
  assert.match(loadMethod, /mustPersistRecovery = false/);
});

test('app-process interruption recovery converts stale running and pending tasks to retry-aware errors', () => {
  assert.match(loadMethod, /x\.optString\("status"\) == "running" \|\| x\.optString\("status"\) == "pending"/);
  assert.match(loadMethod, /\.put\("status", "error"\)/);
  assert.match(loadMethod, /\.put\("recoveryReason", "app_process_ended"\)/);
  assert.match(loadMethod, /localTaskRecoveredInterruptedCount = recovered/);
  assert.match(loadMethod, /arr\.length\(\) > 50/);
  assert.match(loadMethod, /x\.put\("retryable", retryableKind && retryablePayload/);
});

test('process-recovered tasks clear volatile execution and cancellation state', () => {
  assert.match(loadMethod, /x\.remove\("pendingFinalStatus"\)/);
  assert.match(loadMethod, /x\.remove\("executionFinished"\)/);
  assert.match(loadMethod, /\.put\("cancellationRequested", false\)/);
  assert.match(loadMethod, /interrupted by app restart/);
});

test('load is serialized and occurs once even when history is empty', () => {
  assert.match(source, /private val localTaskLoadLock = Any\(\)/);
  assert.match(loadMethod, /synchronized\(localTaskLoadLock\)/);
  assert.match(loadMethod, /if \(localTaskLoaded\) return/);
  assert.match(loadMethod, /localTaskLoaded = true/);
});

test('task save snapshots do not invert task and persistence locks', () => {
  const rejectStart = source.indexOf('catch (e: java.util.concurrent.RejectedExecutionException)');
  const rejectEnd = source.indexOf('throw IllegalStateException("Android Local task executor is unavailable"', rejectStart);
  const rejectBlock = source.slice(rejectStart, rejectEnd);
  assert.ok(rejectBlock.indexOf('synchronized(task)') < rejectBlock.indexOf('localTaskSave()'));
  const taskMonitorClose = rejectBlock.indexOf('\n            }\n            localTaskCancels.remove(id)');
  const saveAt = rejectBlock.indexOf('localTaskSave()');
  assert.ok(taskMonitorClose >= 0 && saveAt > taskMonitorClose,
    'task monitor must be released before the persistence lock is acquired');
});

test('AI task_list reports persistence state and interrupted recovery evidence', () => {
  assert.match(toolsSource, /task_list'.*task-history persistence and app-restart recovery diagnostics/);
  assert.match(taskListBranch, /Task history persistence:/);
  assert.match(taskListBranch, /recoveredInterruptedTasks/);
  assert.match(taskListBranch, /invalidRecordsSkipped/);
  assert.match(taskListBranch, /historyTruncated/);
  assert.match(taskListBranch, /persistence\.warning/);
  assert.match(taskListBranch, /persistence\.writeError/);
  assert.match(taskListBranch, /recoveryReason === 'app_process_ended'/);
});

test('Android AI bridge module and generated bundle include the canonical task-list implementation', () => {
  assert.equal(androidBridgeMirror, bridgeSource);
  assert.ok(androidBundle.includes("Task history persistence:"));
  assert.ok(androidBundle.includes("recoveryReason === 'app_process_ended'"));
});
