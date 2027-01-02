/*
 * Deleting a broken container, one whose container.json cannot be read, with containerd and
 * the privileged helpers faked and the container's folder a temporary one (node --test
 * --experimental-test-module-mocks): nothing stays that a later container of its name would meet.
 */
import { after, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import * as base from '../../base/index.js';
import * as mdns from '../../mdns/index.js';
import * as paths from './containerPaths.js';

const root = mkdtempSync(join(tmpdir(), 'wisp-delete-test-'));
after(() => rmSync(root, { recursive: true, force: true }));
paths.setContainerManagerConfig({ containersPath: join(root, 'containers'), resolveMount: () => null });
const netnsPath = (name) => join(root, 'netns', name);

/** Each call of a helper, as a line, and whether the release of an address fails. */
const helperCalls = [];
let releaseFails;
const services = [];

const url = (path) => new URL(path, import.meta.url).href;
mock.module(url('./containerPaths.js'), { exports: { ...paths, getContainerNetnsPath: netnsPath } });
mock.module(url('../../mdns/index.js'), { exports: { ...mdns, deregisterServicesForContainer: async (name) => { services.push(name); } } });
mock.module(url('../../base/index.js'), {
  exports: {
    ...base,
    runPrivileged: async (path, args) => {
      const helper = basename(path);
      helperCalls.push([helper, ...args].join(' '));
      if (helper === 'wisp-cni' && releaseFails) throw Object.assign(new Error('exit 1'), { reason: 'error', detail: 'the DHCP daemon is down' });
      if (helper === 'wisp-netns') rmSync(netnsPath(args[1]));
      return { stdout: '' };
    },
  },
});

const { containerState } = await import('./containerManagerConnection.js');
const { assertContainerState } = await import('./containerManagerLifecycle.js');
const { deleteContainer } = await import('./containerManagerDelete.js');

/** What containerd holds, by kind: the names of its tasks (name → status), containers and snapshots. */
const containerd = { tasks: new Map(), containers: new Set(), snapshots: new Set() };
const NOT_FOUND = 5;
const answer = (reply, found, value = {}) => (found ? reply(null, value) : reply(Object.assign(new Error('not found'), { code: NOT_FOUND })));
containerState.connected = true;
containerState.clients = {
  tasks: {
    get: ({ containerId }, _m, _o, reply) => answer(reply, containerd.tasks.has(containerId), { process: { pid: 7, status: containerd.tasks.get(containerId) } }),
    kill: ({ containerId }, _m, _o, reply) => {
      answer(reply, containerd.tasks.has(containerId));
      containerd.tasks.set(containerId, 'STOPPED');
    },
    delete: ({ containerId }, _m, _o, reply) => answer(reply, containerd.tasks.delete(containerId)),
  },
  containers: { delete: ({ id }, _m, _o, reply) => answer(reply, containerd.containers.delete(id)) },
  snapshots: { remove: ({ key }, _m, _o, reply) => answer(reply, containerd.snapshots.delete(key)) },
};

const folder = join(root, 'containers', 'web');

/** A container `web` whose record cannot be read, with `status` its task's, or none. */
function brokenContainer(status) {
  mkdirSync(join(folder, 'files'), { recursive: true });
  mkdirSync(join(folder, 'runs'));
  writeFileSync(join(folder, 'files', 'data'), 'kept');
  writeFileSync(join(folder, 'container.json'), '{"network":');
  mkdirSync(join(root, 'netns'), { recursive: true });
  writeFileSync(netnsPath('web'), '');
  if (status) containerd.tasks.set('web', status);
  containerd.containers.add('web');
  containerd.snapshots.add('web');
}

/** Nothing of `web` is left but, with `filesKept`, its files. */
function assertNameFree({ filesKept = false } = {}) {
  assert.deepEqual([containerd.tasks.size, containerd.containers.size, containerd.snapshots.size], [0, 0, 0]);
  assert.equal(existsSync(netnsPath('web')), false);
  assert.equal(existsSync(join(folder, 'container.json')), false);
  assert.equal(existsSync(join(folder, 'runs')), false);
  assert.equal(existsSync(join(folder, 'files', 'data')), filesKept);
  assert.equal(existsSync(folder), filesKept);
  assert.deepEqual(services, ['web']);
}

beforeEach(() => {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root);
  containerd.tasks.clear();
  containerd.containers.clear();
  containerd.snapshots.clear();
  helperCalls.length = 0;
  services.length = 0;
  releaseFails = false;
});

test('a broken container can be deleted and nothing else; one that is missing cannot', async () => {
  brokenContainer(null);
  await assertContainerState('web', 'delete');
  for (const what of ['exists', 'start', 'stop']) await assert.rejects(assertContainerState('web', what), { code: 'PARSE_ERROR' }, what);
  await assert.rejects(assertContainerState('none', 'delete'), { code: 'CONTAINER_NOT_FOUND' });
});

for (const status of ['RUNNING', 'STOPPED', null]) {
  test(`the delete of a broken container with ${status ? `a ${status} task` : 'no task'} leaves its name free, its address released by its name alone`, async () => {
    brokenContainer(status);
    await deleteContainer('web');
    assertNameFree();
    assert.deepEqual(helperCalls, ['wisp-cni del web', 'wisp-netns delete web']);
  });
}

test('with its files kept, only they stay', async () => {
  brokenContainer(null);
  await deleteContainer('web', false);
  assertNameFree({ filesKept: true });
});

test('a container.json that is a directory goes too', async () => {
  brokenContainer(null);
  rmSync(join(folder, 'container.json'));
  mkdirSync(join(folder, 'container.json', 'sub'), { recursive: true });
  await deleteContainer('web', false);
  assertNameFree({ filesKept: true });
});

test('with an address that cannot be released, all the rest goes and the delete says so', async () => {
  brokenContainer('RUNNING');
  releaseFails = true;
  await assert.rejects(deleteContainer('web'), { code: 'CONTAINER_DELETE_INCOMPLETE' });
  assertNameFree();
});
