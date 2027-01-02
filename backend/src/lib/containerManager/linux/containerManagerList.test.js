/*
 * The container list's cache and its announcements, with containerd faked: the
 * modules around the list are mocked (node --test
 * --experimental-test-module-mocks); the containers root is a temporary
 * directory.
 */
import { after, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { containerError, wrapContainerError } from '../containerManagerShared.js';

const root = mkdtempSync(join(tmpdir(), 'wisp-list-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

/** The faked containerd: each task's status by name; `down` fails every lookup. */
const containerd = { tasks: new Map(), down: false, lookups: 0 };
const signals = {};
/** The events streams opened, in order. */
const streams = [];

const url = (path) => new URL(path, import.meta.url).href;
mock.module(url('./containerManagerConnection.js'), {
  exports: {
    containerError,
    wrapContainerError,
    containerState: { connected: true, watchEvents: true, clients: {}, logger: null, containerStartTimes: new Map() },
    getClient: () => ({}),
    callStream: () => { streams.push(Object.assign(new EventEmitter(), { cancel() {} })); return streams.at(-1); },
    subscribeContainerdConnect: (h) => { signals.connect = h; return () => {}; },
    subscribeContainerdDisconnect: (h) => { signals.disconnect = h; return () => {}; },
    subscribeContainerdConnectFailed: () => () => {},
    retryConnect: async () => {},
    NAMESPACE: 'wisp',
  },
});
mock.module(url('./containerPaths.js'), {
  exports: { getContainersPath: () => root, getContainerDir: (name) => join(root, name) },
});
mock.module(url('./containerManagerLifecycle.js'), {
  exports: {
    getTaskState: async (name) => {
      containerd.lookups += 1;
      if (containerd.down) throw containerError('NO_CONTAINERD', 'containerd is not reachable');
      const status = containerd.tasks.get(name);
      return status ? { status, pid: 1 } : null;
    },
  },
});
mock.module(url('./procUptime.js'), { exports: { processUptimeMsFromProc: async () => null } });
mock.module(url('./containerManagerPendingRestart.js'), { exports: { pendingRestartInForce: async () => null } });
mock.module(url('../../mdns/index.js'), { exports: { getRegisteredHostname: () => null } });
mock.module(url('./containerManagerImageMeta.js'), { exports: { readLibraryDigestMap: async () => new Map() } });
mock.module(url('./containerManagerRestartPolicy.js'), {
  exports: {
    handleTaskExitEvent: () => {},
    getScheduledRestart: () => null,
    subscribeScheduledRestartChange: () => () => {},
  },
});

const { containerState } = await import('./containerManagerConnection.js');
const {
  findContainersUsingImage, findContainersUsingStorageMount, getContainerConfig, getRunningContainerCount, listContainers,
  listReadableContainers, readContainerImageUsers, refreshContainerListCache,
  subscribeContainerListChange, subscribeContainerdReconnect,
} = await import('./containerManagerList.js');

/** Each announcement the subscribers got: a list's names and states, or null for an error. */
const frames = [];
subscribeContainerListChange((list) => { frames.push(list ? list.map((c) => `${c.name}:${c.state}`) : null); });

function create(name, image = 'busybox') {
  mkdirSync(join(root, name), { recursive: true });
  writeFileSync(join(root, name, 'container.json'), JSON.stringify({ name, image }));
}

beforeEach(() => {
  signals.disconnect();
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root);
  containerd.tasks.clear();
  containerd.down = false;
  containerd.lookups = 0;
  frames.length = 0;
});

test('a refresh that gives the same list announces nothing; a changed one announces it', async () => {
  create('c');
  await listContainers();
  await refreshContainerListCache();
  await refreshContainerListCache();
  assert.deepEqual(frames, [['c:stopped']]);
  containerd.tasks.set('c', 'RUNNING');
  await refreshContainerListCache();
  assert.deepEqual(frames, [['c:stopped'], ['c:running']]);
});

test('list to error announces one error, the same error nothing, and error to list the list', async () => {
  create('c');
  await listContainers();
  containerd.down = true;
  await refreshContainerListCache();
  await assert.rejects(listContainers(), (err) => err.code === 'NO_CONTAINERD');
  await assert.rejects(listContainers(), (err) => err.code === 'NO_CONTAINERD');
  assert.deepEqual(frames, [['c:stopped'], null]);
  containerd.down = false;
  await listContainers();
  assert.deepEqual(frames, [['c:stopped'], null, ['c:stopped']]);
});

test('a directory without container.json is not a container', async () => {
  create('c');
  mkdirSync(join(root, 'kept', 'files'), { recursive: true });
  assert.deepEqual((await listContainers()).map((c) => c.name), ['c']);
});

/** Break `name`'s record; answers what the list says of it. */
function breakRecord(name) {
  writeFileSync(join(root, name, 'container.json'), '{"env":{"TOKEN":"hunter2"},,}');
  return { name, type: 'container', state: 'broken', error: `The configuration of container "${name}" is not valid JSON: line 1 column 28` };
}
const byName = (list) => Object.fromEntries(list.map((c) => [c.name, c]));

test('a container whose record cannot be read is listed as broken with the reason, its process running or not; every other is as it is', async () => {
  for (const name of ['a', 'b', 'c', 'd']) create(name);
  containerd.tasks.set('a', 'RUNNING');
  containerd.tasks.set('b', 'RUNNING');
  const whole = byName(await listContainers());
  const broken = breakRecord('b');
  rmSync(join(root, 'c', 'container.json'));
  mkdirSync(join(root, 'c', 'container.json'));
  await refreshContainerListCache();
  assert.deepEqual(byName(await listContainers()), {
    a: whole.a,
    b: broken,
    c: { name: 'c', type: 'container', state: 'broken', error: 'Cannot read the configuration of container "c": illegal operation on a directory (EISDIR)' },
    d: whole.d,
  });
  assert.equal(await getRunningContainerCount(), 1);
  assert.deepEqual((await listReadableContainers()).map((c) => c.name).sort(), ['a', 'd']);
  await assert.rejects(getContainerConfig('b'), (err) => err.code === 'PARSE_ERROR' && `${err.message}: ${err.raw}` === broken.error);
});

test('a broken record repaired by hand, which nothing signals, makes it a container again at the next read', async () => {
  create('c');
  breakRecord('c');
  assert.equal((await listContainers())[0].state, 'broken');
  create('c');
  assert.equal((await listContainers())[0].state, 'stopped');
  assert.deepEqual(frames, [['c:broken'], ['c:stopped']]);
});

test('a record that breaks by hand is listed as broken once its detail was asked for, with nothing else to signal it', async () => {
  create('c');
  await listContainers();
  const broken = breakRecord('c');
  await assert.rejects(getContainerConfig('c'), { code: 'PARSE_ERROR' });
  assert.deepEqual(await listContainers(), [broken]);
});

test('a broken container is logged once while it lasts, however often and by whatever the records are read', async () => {
  const lines = [];
  containerState.logger = { warn: (fields) => lines.push([fields.container, fields.err]) };
  create('told');
  create('d');
  const { error } = breakRecord('told');
  for (let i = 0; i < 3; i += 1) {
    assert.deepEqual((await listReadableContainers()).map((c) => c.name), ['d']);
    await listContainers();
  }
  assert.deepEqual(lines, [['told', error]]);
  create('told');
  await listReadableContainers();
  breakRecord('told');
  await refreshContainerListCache();
  containerState.logger = null;
  assert.deepEqual(lines, [['told', error], ['told', error]]);
});

test('a container that is not running has no uptime, and no pid without a process: null, never zero', async () => {
  create('c');
  const stopped = await getContainerConfig('c');
  assert.deepEqual([stopped.state, stopped.pid, stopped.uptime], ['stopped', null, null]);
  // A task that exited stays in containerd, its pid with it, until the next start.
  containerd.tasks.set('c', 'STOPPED');
  const exited = await getContainerConfig('c');
  assert.deepEqual([exited.state, exited.pid, exited.uptime], ['stopped', null, null]);
  containerd.tasks.set('c', 'PAUSED');
  const paused = await getContainerConfig('c');
  assert.deepEqual([paused.state, paused.pid, paused.uptime], ['paused', 1, null]);
});

test('a container uses the image it names, verbatim or once normalized, and no other version of it', async () => {
  create('api', 'localhost/app:2');
  create('web', 'localhost/app:2');
  create('proxy', 'caddy:2');
  const usersOf = await readContainerImageUsers();
  for (const [image, users] of [
    ['localhost/app:2', ['api', 'web']], ['localhost/app:1', []], ['localhost/app', []],
    ['docker.io/library/caddy:2', ['proxy']], ['caddy:2', ['proxy']],
  ]) {
    assert.deepEqual(usersOf(image).sort(), users, image);
    assert.deepEqual((await findContainersUsingImage(image)).sort(), users, image);
  }
});

test('what uses an image or a host mount cannot be told while one container is broken, and the refusal names it', async () => {
  create('c');
  create('d');
  // Broken since the list was read, and as the list has it.
  await listContainers();
  const { error } = breakRecord('c');
  for (let i = 0; i < 2; i += 1) {
    for (const read of [() => readContainerImageUsers(), () => findContainersUsingImage('localhost/app:1'), () => findContainersUsingStorageMount('nas')]) {
      await assert.rejects(read(), (err) => err.code === 'PARSE_ERROR' && `${err.message}: ${err.raw}` === error);
    }
    await refreshContainerListCache();
  }
});

test('each announcement comes with the list before it: null after an error and at first', async () => {
  const names = (list) => list && list.map((c) => c.name);
  const told = [];
  const unsubscribe = subscribeContainerListChange((list, previous) => { told.push([names(list), names(previous)]); });
  create('c');
  await listContainers();
  create('d');
  await refreshContainerListCache();
  containerd.down = true;
  await refreshContainerListCache();
  containerd.down = false;
  await listContainers();
  unsubscribe();
  assert.deepEqual(told.map(([list, previous]) => [list?.sort() ?? null, previous?.sort() ?? null]), [
    [['c'], null], [['c', 'd'], ['c']], [null, ['c', 'd']], [['c', 'd'], null],
  ]);
});

test('an events stream that broke is opened again, and that says containerd was away; the first one does not', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let times = 0;
  const off = subscribeContainerdReconnect(() => { times += 1; });
  signals.connect();
  const opened = streams.length;
  assert.equal(times, 0);
  streams.at(-1).emit('error', new Error('Connection dropped'));
  assert.equal(times, 0);
  t.mock.timers.tick(1000);
  assert.deepEqual([streams.length, times], [opened + 1, 1]);
  off();
});
