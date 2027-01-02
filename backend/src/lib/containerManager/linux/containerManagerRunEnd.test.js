/*
 * When a container's run is closed after its process ended by itself, with containerd's
 * tasks faked, the run files in a temporary folder and a stand-in for the embedder's lock
 * (node --test --experimental-test-module-mocks).
 */
import { after, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as mdns from '../../mdns/index.js';

const url = (path) => new URL(path, import.meta.url).href;
mock.module(url('../../mdns/index.js'), { exports: { ...mdns, deregisterServicesForContainer: async () => {} } });

/** What an operation holds: container name → who waits for it, in order. */
const held = new Map();
function free(name) {
  const next = held.get(name).shift();
  if (next) next();
  else held.delete(name);
}
function tryLock(name) {
  if (held.has(name)) return null;
  held.set(name, []);
  return () => free(name);
}
const lockWhenFree = (name) => new Promise((resolve) => {
  const release = tryLock(name);
  if (release) resolve(release);
  else held.get(name).push(() => resolve(() => free(name)));
});

/** name → its task in containerd. */
const tasks = new Map();
const NOT_FOUND = 5;
const answer = (reply, value) => (value ? reply(null, value) : reply(Object.assign(new Error('not found'), { code: NOT_FOUND })));

const { containerState } = await import('./containerManagerConnection.js');
const { setContainerManagerConfig } = await import('./containerPaths.js');
const { setOperationLock } = await import('./containerOperationGuard.js');
const { createNewRun, listContainerRuns } = await import('./containerManagerLogs.js');
const { cleanupTask } = await import('./containerManagerLifecycle.js');
const { handleContainerExit } = await import('./containerManagerRestartPolicy.js');
const { cancelPendingRestart, getScheduledRestart } = await import('./containerManagerRestartState.js');
const { subscribeContainerChange } = await import('./containerManagerChange.js');
const { closeEndedRuns } = await import('./containerManagerBoot.js');

containerState.clients = {
  tasks: {
    get: ({ containerId }, metadata, options, reply) => answer(reply, tasks.get(containerId) && { process: tasks.get(containerId) }),
    delete: ({ containerId }, metadata, options, reply) => {
      answer(reply, tasks.get(containerId));
      tasks.set(containerId, null);
    },
  },
};
setOperationLock({ tryAcquireOperationLock: tryLock, acquireOperationLockWhenFree: lockWhenFree });

const root = mkdtempSync(join(tmpdir(), 'wisp-run-end-test-'));
after(() => rmSync(root, { recursive: true, force: true }));
setContainerManagerConfig({ containersPath: root, resolveMount: () => null });

const ENDED = new Date('2026-03-04T05:06:07.000Z');
const ended = { seconds: String(ENDED.getTime() / 1000), nanos: 0 };
const exit = (name, pid, exitStatus) => ({ containerId: name, id: name, pid, exitStatus, exitedAt: ended });
const lastRun = async (name) => {
  const [{ endedAt, exitCode }] = await listContainerRuns(name);
  return { endedAt, exitCode };
};
const OPEN = { endedAt: null, exitCode: null };

/** What an open page is told to read again, and the run as it is then. */
const told = [];
subscribeContainerChange((name) => { told.push(lastRun(name).then((run) => [name, run])); });

/** A container with an open run. */
async function container(name, task, restartPolicy = 'never') {
  mkdirSync(join(root, name));
  writeFileSync(join(root, name, 'container.json'), JSON.stringify({ name, restartPolicy }));
  tasks.set(name, task);
  await createNewRun(name);
}

/** Once the lock of `name` is free and nobody waits for it. */
const settled = async (name) => (await lockWhenFree(name))();

beforeEach(() => {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root);
  tasks.clear();
  told.length = 0;
});

test('a process that ends while an operation holds its container: the run closes when that ends, with the moment of the exit, and its restart is scheduled at once', async () => {
  await container('c', { pid: 7, status: 'STOPPED' }, 'always');
  const release = tryLock('c');
  await handleContainerExit(exit('c', 7, 3));
  assert.equal(getScheduledRestart('c')?.attempt, 1);
  cancelPendingRestart('c');
  assert.deepEqual(await lastRun('c'), OPEN);
  assert.deepEqual(told, []);
  release();
  await settled('c');
  assert.deepEqual(await lastRun('c'), { endedAt: ENDED.toISOString(), exitCode: 3 });
  assert.deepEqual(await Promise.all(told), [['c', { endedAt: ENDED.toISOString(), exitCode: 3 }]]);
});

test('the run stays open when the operation that held the container started it again', async () => {
  await container('c', { pid: 7, status: 'STOPPED' });
  const release = tryLock('c');
  await handleContainerExit(exit('c', 7, 1));
  tasks.set('c', { pid: 8, status: 'RUNNING' });
  release();
  await settled('c');
  assert.deepEqual(await lastRun('c'), OPEN);
});

test('with the container free, the run closes at the exit; a task deleted by a command ends its run at the same moment', async () => {
  await container('c', { pid: 7, status: 'STOPPED' });
  await handleContainerExit(exit('c', 7, 137));
  assert.deepEqual(await lastRun('c'), { endedAt: ENDED.toISOString(), exitCode: 137 });

  await container('d', { pid: 9, status: 'STOPPED', exitStatus: 2, exitedAt: ended });
  await cleanupTask('d');
  assert.deepEqual(await lastRun('d'), { endedAt: ENDED.toISOString(), exitCode: 2 });
});

test('a broken container whose process ends is not restarted; its run closes', async () => {
  await container('c', { pid: 7, status: 'STOPPED' }, 'always');
  writeFileSync(join(root, 'c', 'container.json'), '{');
  const warned = [];
  containerState.logger = { info() {}, warn: (fields) => warned.push(fields.container) };
  await handleContainerExit(exit('c', 7, 3));
  containerState.logger = null;
  assert.deepEqual(warned, ['c']);
  assert.equal(getScheduledRestart('c'), null);
  assert.deepEqual(await lastRun('c'), { endedAt: ENDED.toISOString(), exitCode: 3 });
});

test('the runs whose process ended unseen are closed, one a command holds once that ends, and no running one; a damaged record stops none', async () => {
  const stopped = { pid: 7, status: 'STOPPED', exitStatus: 4, exitedAt: ended };
  await container('ended', stopped);
  await container('held', stopped);
  await container('running', { pid: 8, status: 'RUNNING' });
  await container('host-restarted', null);
  mkdirSync(join(root, 'damaged'));
  writeFileSync(join(root, 'damaged', 'container.json'), '{');
  const release = tryLock('held');
  const passedOver = [];
  containerState.logger = { info() {}, warn: (fields) => passedOver.push(fields.container) };
  await closeEndedRuns({ log: { warn: assert.fail }, signal: new AbortController().signal });
  containerState.logger = null;
  assert.deepEqual(passedOver, ['damaged']);
  const closed = { endedAt: ENDED.toISOString(), exitCode: 4 };
  assert.deepEqual(await lastRun('ended'), closed);
  assert.deepEqual(await lastRun('running'), OPEN);
  const unknown = await lastRun('host-restarted');
  assert.ok(unknown.endedAt);
  assert.equal(unknown.exitCode, null);
  assert.deepEqual(await lastRun('held'), OPEN);
  release();
  await settled('held');
  assert.deepEqual(await lastRun('held'), closed);
  assert.deepEqual((await Promise.all(told)).map(([name]) => name).sort(), ['ended', 'held', 'host-restarted']);
});

test('with containerd away again, the runs stay open for its next answer', async () => {
  await container('c', { pid: 7, status: 'STOPPED', exitStatus: 0, exitedAt: ended });
  const { tasks: client } = containerState.clients;
  const UNAVAILABLE = 14;
  containerState.clients.tasks = { get: (request, metadata, options, reply) => reply(Object.assign(new Error('gone'), { code: UNAVAILABLE })) };
  const pass = () => closeEndedRuns({ log: { warn: assert.fail }, signal: new AbortController().signal });
  await pass();
  assert.deepEqual(await lastRun('c'), OPEN);
  containerState.clients.tasks = client;
  await pass();
  assert.deepEqual(await lastRun('c'), { endedAt: ENDED.toISOString(), exitCode: 0 });
});
