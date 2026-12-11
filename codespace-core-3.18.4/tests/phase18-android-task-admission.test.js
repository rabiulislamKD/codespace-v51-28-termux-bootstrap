const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const source = fs.readFileSync(path.join(root, 'app/src/main/java/com/codespace/android/MainActivity.kt'), 'utf8');
const start = source.indexOf('    private fun localTaskCreate(body: JSONObject): JSONObject {');
const end = source.indexOf('    private fun localTaskCancel(id: String): JSONObject {', start);
const method = source.slice(start, end);

test('task admission has a dedicated synchronization lock', () => {
  assert.match(source, /private val localTaskAdmissionLock = Any\(\)/);
});

test('single-task capacity is rechecked inside the admission lock', () => {
  const lockAt = method.indexOf('synchronized(localTaskAdmissionLock)');
  const guardAt = method.indexOf('localTasks.values.any { it.optString("status") == "running" }', lockAt);
  const registrationAt = method.indexOf('localTasks[id] = admittedTask', lockAt);
  assert.ok(lockAt >= 0 && guardAt > lockAt && registrationAt > guardAt);
});

test('task registration and cancellation token are reserved atomically', () => {
  const lockAt = method.indexOf('synchronized(localTaskAdmissionLock)');
  const closeAt = method.indexOf('\n        }\n        executor.execute {', lockAt);
  const section = method.slice(lockAt, closeAt);
  assert.match(section, /localTasks\[id\] = admittedTask/);
  assert.match(section, /localTaskCancels\[id\] = admittedCancel/);
  assert.match(section, /localTaskSave\(\)/);
});

test('approval and workspace preparation are not performed while admission lock is held', () => {
  const lockAt = method.indexOf('synchronized(localTaskAdmissionLock)');
  assert.ok(method.indexOf('prepareExecutionWorkspace()') < lockAt);
  assert.ok(method.indexOf('requestLocalApproval(') < lockAt);
});

test('worker scheduling occurs only after the task has been registered', () => {
  const registrationAt = method.indexOf('localTasks[id] = admittedTask');
  const scheduleAt = method.indexOf('executor.execute {', registrationAt);
  assert.ok(scheduleAt > registrationAt);
});

test('failed task persistence rolls back the in-memory admission reservation', () => {
  const saveAt = method.indexOf('localTaskSave()', method.indexOf('localTasks[id] = admittedTask'));
  const catchAt = method.indexOf('} catch (e: Exception)', saveAt);
  assert.ok(saveAt >= 0 && catchAt > saveAt);
  const rollback = method.slice(catchAt, method.indexOf('Pair(admittedTask, admittedCancel)', catchAt));
  assert.match(rollback, /localTaskCancels\.remove\(id\)/);
  assert.match(rollback, /localTasks\.remove\(id\)/);
});

test('executor rejection publishes an error and releases the reserved task slot', () => {
  assert.match(method, /catch \(e: java\.util\.concurrent\.RejectedExecutionException\)/);
  const rejectedAt = method.indexOf('catch (e: java.util.concurrent.RejectedExecutionException)');
  const block = method.slice(rejectedAt);
  assert.match(block, /\.put\("status", "error"\)/);
  assert.match(block, /localTaskCancels\.remove\(id\)/);
  assert.match(block, /localTaskSave\(\)/);
  assert.match(block, /Android Local task executor is unavailable/);
});
