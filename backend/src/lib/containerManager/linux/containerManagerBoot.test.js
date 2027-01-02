/*
 * The start's container passes beside commands, as when containerd answers
 * after the port opened: what a command holds or has done is left as it is.
 * The modules around them are faked (node --test
 * --experimental-test-module-mocks), and the embedder's lock is a set of names.
 */
import { beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';

import { asRecordUnreadable } from '../../base/index.js';
import { containerError } from '../containerManagerShared.js';
import { setOperationLock } from './containerOperationGuard.js';
import { containerState } from './containerManagerConnection.js';
import { noteContainerStart, noteIntentionalStop } from './containerManagerRestartState.js';

/** The containers an operation holds. */
const held = new Set();
function tryLock(name) {
  if (held.has(name)) return null;
  held.add(name);
  return () => { held.delete(name); };
}

/** name → { status, autostart, broken } */
const containers = new Map();
const started = [];
const resumed = [];
/** Runs once the list is read: what happens between that and a container's turn. */
let afterList = () => {};
/** Runs at each start, before it ends. */
let onStart = () => {};

const url = (path) => new URL(path, import.meta.url).href;
mock.module(url('./containerManagerConfigIo.js'), {
  exports: {
    writeContainerConfig: async () => {},
    notifyContainerConfigWrite: () => {},
    subscribeContainerConfigWrite: () => () => {},
    readContainerConfig: async (name) => {
      if (!containers.has(name)) throw containerError('CONTAINER_NOT_FOUND', `Container "${name}" not found`);
      if (containers.get(name).broken) throw asRecordUnreadable(containerError('PARSE_ERROR', `The configuration of container "${name}" is not valid JSON`));
      return { name, autostart: containers.get(name).autostart };
    },
  },
});
mock.module(url('./containerManagerList.js'), {
  exports: {
    readReadableContainers: async () => [],
    listContainers: async () => {
      const list = [...containers].map(([name, { status, broken }]) => ({ name, state: broken ? 'broken' : status?.toLowerCase() ?? 'stopped' }));
      afterList();
      return list;
    },
  },
});
mock.module(url('./containerManagerLifecycle.js'), {
  exports: {
    waitForStop: async () => true,
    cleanupTask: async () => null,
    getTaskState: async (name) => {
      if (!containerState.connected) throw containerError('NO_CONTAINERD', 'Not connected to containerd');
      return containers.get(name)?.status ? { status: containers.get(name).status } : null;
    },
    resumeContainer: async (name) => { resumed.push(name); },
  },
});
mock.module(url('./containerManagerStart.js'), {
  exports: {
    startContainer: async (name) => {
      started.push(name);
      onStart(name);
    },
  },
});

const { deleteContainer } = await import('./containerManagerDelete.js');
const { renameContainer } = await import('./containerManagerRename.js');
const {
  startAutostartContainersAtBackendBoot, resumeStalePausedContainersAtBackendBoot,
} = await import('./containerManagerBoot.js');

setOperationLock({ tryAcquireOperationLock: tryLock, acquireOperationLockWhenFree: async () => assert.fail('nothing here waits for a lock') });

const warnings = [];
/** The container each warning names. */
const warned = [];
const log = {
  info() {},
  warn: (fields, message) => {
    warnings.push(message);
    warned.push(fields.container);
  },
};
const running = () => ({ log, signal: new AbortController().signal });

beforeEach(() => {
  containerState.connected = true;
  containers.clear();
  started.length = 0;
  resumed.length = 0;
  warnings.length = 0;
  warned.length = 0;
  afterList = () => {};
  onStart = () => {};
});

test('autostart starts the stopped containers that have it, and frees each once started', async () => {
  containers.set('on', { status: 'RUNNING', autostart: true });
  containers.set('off', { status: null, autostart: false });
  containers.set('auto', { status: null, autostart: true });
  await startAutostartContainersAtBackendBoot(running());
  assert.deepEqual(started, ['auto']);
  assert.equal(held.size, 0);
});

test('autostart passes over a container a command holds, and one started or stopped since Wisp started', async () => {
  for (const name of ['held', 'stopped-since', 'started-since', 'untouched']) containers.set(name, { status: null, autostart: true });
  let release;
  afterList = () => {
    release = tryLock('held');
    noteIntentionalStop('stopped-since', 12);
    noteContainerStart('started-since');
  };
  await startAutostartContainersAtBackendBoot(running());
  release();
  assert.deepEqual(started, ['untouched']);
  assert.deepEqual(warnings, []);
});

test('autostart starts a container whose rename or delete was refused while containerd was down', async () => {
  for (const name of ['renamed', 'deleted']) containers.set(name, { status: null, autostart: true });
  containerState.connected = false;
  await assert.rejects(renameContainer('renamed', 'other'), { code: 'NO_CONTAINERD' });
  await assert.rejects(deleteContainer('deleted'), { code: 'NO_CONTAINERD' });
  containerState.connected = true;
  await startAutostartContainersAtBackendBoot(running());
  assert.deepEqual(started, ['renamed', 'deleted']);
});

test('a container left paused is resumed; one a running backup paused is not, nor one whose backup ended since', async () => {
  for (const name of ['left', 'in-backup', 'backed-up']) containers.set(name, { status: 'PAUSED', autostart: false });
  const release = tryLock('in-backup');
  afterList = () => { containers.get('backed-up').status = 'RUNNING'; };
  await resumeStalePausedContainersAtBackendBoot(running());
  release();
  assert.deepEqual(resumed, ['left']);
});

test('Wisp stopping ends the autostart at the container it is at, with one line for the start that was cut', async () => {
  for (const name of ['a', 'b', 'c']) containers.set(name, { status: null, autostart: true });
  const stopping = new AbortController();
  onStart = () => {
    stopping.abort();
    throw containerError('NO_CONTAINERD', 'Not connected to containerd');
  };
  await startAutostartContainersAtBackendBoot({ log, signal: stopping.signal });
  assert.deepEqual(started, ['a']);
  assert.equal(warnings.length, 1);
});

test('autostart and the resume of a paused container pass over a broken one, with a line that names it, and do the others', async () => {
  containers.set('a', { status: null, autostart: true });
  containers.set('bad', { status: 'PAUSED', autostart: true, broken: true });
  containers.set('z', { status: null, autostart: true });
  containers.set('left', { status: 'PAUSED', autostart: false });
  await startAutostartContainersAtBackendBoot(running());
  assert.deepEqual([started, warned], [['a', 'z'], ['bad']]);
  await resumeStalePausedContainersAtBackendBoot(running());
  assert.deepEqual([resumed, warned], [['left'], ['bad', 'bad']]);
});
