const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const source = fs.readFileSync(path.join(root, 'app/src/main/java/com/codespace/android/MainActivity.kt'), 'utf8');
const bridgeSource = fs.readFileSync(path.join(root, 'codespace-core-3.18.4/src-js/09-browser-bridge.js'), 'utf8');
const toolsSource = fs.readFileSync(path.join(root, 'codespace-core-3.18.4/src-js/08-tools.js'), 'utf8');
const renderSource = fs.readFileSync(path.join(root, 'codespace-core-3.18.4/src-js/06-chat-render.js'), 'utf8');
const cancelStart = source.indexOf('    private fun localTaskCancel(id: String): JSONObject {');
const cancelEnd = source.indexOf('\n\n\n    /** File > Firebase Connect:', cancelStart);
const cancelMethod = source.slice(cancelStart, cancelEnd);
const createStart = source.indexOf('    private fun localTaskCreate(body: JSONObject): JSONObject {');
const createEnd = source.indexOf('    private fun localTaskCancel(id: String): JSONObject {', createStart);
const createMethod = source.slice(createStart, createEnd);

test('cancel requests do not report completion before the worker exits', () => {
  assert.ok(cancelStart >= 0 && cancelEnd > cancelStart);
  assert.match(cancelMethod, /\.put\("cancellationRequested", true\)/);
  assert.match(cancelMethod, /\.put\("cancellable", false\)/);
  assert.doesNotMatch(cancelMethod, /\.put\("status",\s*"cancelled"\)/);
  assert.match(cancelMethod, /stopping task/);
});

test('a cancellation request keeps the worker cancellation token active', () => {
  assert.match(cancelMethod, /localTaskCancels\[id\]/);
  assert.match(cancelMethod, /cancel\.set\(true\)/);
  assert.doesNotMatch(cancelMethod, /localTaskCancels\.remove\(id\)/);
});

test('cancel does not drop the process registration before worker cleanup', () => {
  assert.match(cancelMethod, /localTaskProcesses\[id\]/);
  assert.doesNotMatch(cancelMethod, /localTaskProcesses\.remove\(id\)/);
  assert.match(cancelMethod, /process\.destroy\(\)/);
  assert.match(cancelMethod, /process\.destroyForcibly\(\)/);
  assert.match(cancelMethod, /process\.waitFor\(1200, TimeUnit\.MILLISECONDS\)/);
});

test('a cancelling task continues to occupy the single-task execution slot', () => {
  assert.match(createMethod, /localTasks\.values\.count\s*\{\s*it\.optString\("status"\) == "running"\s*\}\s*>= 1/);
  assert.match(cancelMethod, /task\.optString\("status"\) == "running"/);
  assert.doesNotMatch(cancelMethod, /\.put\("status",\s*"cancelled"\)/);
});

test('worker records cancellation as pending and publishes it only after finalization', () => {
  assert.match(createMethod, /val wasCancelled = e is java\.util\.concurrent\.CancellationException \|\| cancel\.get\(\)/);
  assert.match(createMethod, /\.put\("pendingFinalStatus", if \(wasCancelled\) "cancelled" else "error"\)/);
  assert.match(createMethod, /val finalStatus = task\.optString\("pendingFinalStatus"\)/);
  assert.match(createMethod, /task\.put\("status", finalStatus\)/);
});

test('failure and cancellation transitions are serialized before teardown begins', () => {
  const catchAt = createMethod.indexOf('            } catch (e: Exception) {');
  const finallyAt = createMethod.indexOf('            } finally {', catchAt);
  const catchBlock = createMethod.slice(catchAt, finallyAt);
  assert.match(catchBlock, /synchronized\(task\)/);
  assert.match(catchBlock, /pendingFinalStatus/);
  assert.ok(catchBlock.indexOf('pendingFinalStatus') < catchBlock.indexOf('process?.let'));
});

test('completed execution remains running while SAF synchronization is pending', () => {
  const executionBoundary = createMethod.indexOf('.put("executionFinished", true)');
  const syncAt = createMethod.indexOf('finishExecutionWorkspace()');
  const finalStatusAt = createMethod.indexOf('task.put("status", finalStatus)');
  assert.ok(executionBoundary >= 0 && syncAt > executionBoundary && finalStatusAt > syncAt);
  assert.match(createMethod, /\.put\("progress", JSONObject\(\)\.put\("done", 0\).*finalizing task/);
  assert.match(createMethod, /syncing SAF workspace/);
});

test('a second task is blocked until the first task finishes SAF export', () => {
  assert.match(createMethod, /localTasks\.values\.count\s*\{\s*it\.optString\("status"\) == "running"\s*\}\s*>= 1/);
  const syncAt = createMethod.indexOf('finishExecutionWorkspace()');
  const finalStateAt = createMethod.indexOf('task.put("status", finalStatus)');
  assert.ok(finalStateAt > syncAt);
});

test('cancellation is rejected once execution has entered finalization', () => {
  assert.match(cancelMethod, /if \(task\.optBoolean\("executionFinished"\)\)\s*\{\s*finalizing = true/);
  assert.match(cancelMethod, /\.put\("cancellationAccepted", requested \|\| alreadyRequested\)/);
  assert.match(cancelMethod, /\.put\("finalizing", finalizing\)/);
});

test('task stays registered through SAF synchronization and final persistence', () => {
  const finallyStart = createMethod.indexOf('            } finally {');
  const finallyBlock = createMethod.slice(finallyStart);
  const syncAt = finallyBlock.indexOf('finishExecutionWorkspace()');
  const saveAt = finallyBlock.indexOf('localTaskSave()');
  const processRemoveAt = finallyBlock.indexOf('localTaskProcesses.remove(id)');
  const cancelRemoveAt = finallyBlock.indexOf('localTaskCancels.remove(id)');
  assert.ok(syncAt >= 0 && saveAt > syncAt);
  assert.ok(processRemoveAt > saveAt && cancelRemoveAt > saveAt);
});

test('SAF export exceptions are recorded without skipping task cleanup', () => {
  assert.match(createMethod, /try \{ finishExecutionWorkspace\(\) \} catch \(e: Exception\)/);
  assert.match(createMethod, /JSONObject\(\)\.put\("ok", false\)\.put\("error"/);
  assert.match(createMethod, /finally \{\s*\/\/ Keep the task registered as running until execution and SAF export finish\./);
});

test('repeated cancellation requests are idempotent', () => {
  assert.match(cancelMethod, /task\.optBoolean\("cancellationRequested"\)/);
  assert.match(cancelMethod, /alreadyRequested = true/);
});

test('AI task cancellation response distinguishes accepted requests from finalizing tasks', () => {
  assert.match(bridgeSource, /if \(r\.cancellationAccepted\)/);
  assert.match(bridgeSource, /if \(r\.finalizing\)/);
  assert.match(bridgeSource, /not cancellable \(status /);
  assert.match(toolsSource, /completion is reported after process cleanup and workspace synchronization/);
  assert.match(renderSource, /t: 'Task cancellation'/);
});
