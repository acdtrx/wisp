/*
 * The removal of a one-off task against a fake containerd: what goes, in which order,
 * and what stays while its process is on (node --test --experimental-test-module-mocks).
 */
import { beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';

/** What the fake holds of the one task; `status` null: no task. */
let held;
/** When set, a kill leaves the process on. */
let killFails;
/** When set, the state of the task cannot be read. */
let stateUnknown;
let calls;

const fail = (code, message) => Object.assign(new Error(message), { code });
const url = (path) => new URL(path, import.meta.url).href;
mock.module(url('./containerManagerConnection.js'), {
  exports: {
    containerState: { logger: null },
    containerError: fail,
    isWispError: (err) => typeof err?.code === 'string',
    getClient: (name) => name,
    callUnary: async (client, method) => {
      calls.push(`${client}.${method}`);
      if (client === 'tasks' && held.status === null) throw fail('CONTAINER_NOT_FOUND', 'no such task');
      if (method === 'kill') {
        if (!killFails) held.status = 'STOPPED';
      } else if (client === 'tasks') {
        if (held.status !== 'STOPPED') throw fail('CONTAINERD_ERROR', 'cannot delete a running process');
        held.status = null;
      } else {
        if (!held[client]) throw fail('CONTAINER_NOT_FOUND', 'no such object');
        held[client] = false; // containerd does not refuse it while the task is there
      }
      return {};
    },
    packAny() {},
    unpackAny() {},
  },
});
mock.module(url('./containerManagerLifecycle.js'), {
  exports: {
    getTaskState: async () => {
      if (stateUnknown) throw fail('CONTAINERD_ERROR', 'containerd did not answer');
      return held.status === null ? null : { status: held.status };
    },
  },
});
mock.module(url('./containerManagerNetwork.js'), {
  exports: {
    setupNetwork() {}, resolveContainerResolvConf() {}, primaryIPv4FromCni() {}, teardownNetwork: async () => { held.network = false; },
  },
});
mock.module(url('./containerManagerPull.js'), { exports: { getImageConfig() {} } });
mock.module(url('./containerManagerSnapshot.js'), { exports: { SNAPSHOTTER: 'x', SNAPSHOT_REMOVE_DEADLINE_MS: 1, prepareSnapshot() {} } });
mock.module(url('./containerManagerSpec.js'), { exports: { buildOCISpec() {}, OCI_SPEC_TYPE_URL: '' } });
mock.module(url('./containerManagerStats.js'), { exports: { forgetContainerStats() {}, getContainerStats() {} } });
mock.module(url('./containerManagerCreate.js'), { exports: { RUNTIME_NAME: '' } });

const { removeOneOffTask } = await import('./containerManagerOneOffTask.js');

beforeEach(() => {
  held = { status: 'RUNNING', containers: true, snapshots: true, network: true };
  killFails = false;
  stateUnknown = false;
  calls = [];
});

const GONE = { status: null, containers: false, snapshots: false, network: false };

test('everything of a one-off task goes, whether its process is on, was never started, has ended or is gone', async () => {
  for (const status of ['RUNNING', 'CREATED', 'STOPPED', null]) {
    held = { status, containers: true, snapshots: true, network: true };
    await removeOneOffTask('t');
    assert.deepEqual(held, GONE, String(status));
  }
  await removeOneOffTask('t'); // and again, with nothing left
});

test('a process its kill left on keeps everything of it, each time it is tried, until it ends', async (t) => {
  killFails = true;
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  for (let i = 0; i < 2; i += 1) {
    let failure = null;
    removeOneOffTask('t').catch((err) => { failure = err; });
    for (let turn = 0; turn < 100 && !failure; turn += 1) {
      await new Promise(setImmediate);
      t.mock.timers.tick(1000);
    }
    assert.equal(failure?.code, 'CONTAINERD_ERROR');
    assert.deepEqual(held, { status: 'RUNNING', containers: true, snapshots: true, network: true });
  }
  held.status = 'STOPPED';
  await removeOneOffTask('t');
  assert.deepEqual(held, GONE);
});

test('a task whose state cannot be read, and whose delete containerd refuses, keeps everything of it', async () => {
  stateUnknown = true;
  await assert.rejects(removeOneOffTask('t'), { code: 'CONTAINERD_ERROR' });
  assert.deepEqual(held, { status: 'RUNNING', containers: true, snapshots: true, network: true });
  assert.deepEqual(calls, ['tasks.delete']);
});
