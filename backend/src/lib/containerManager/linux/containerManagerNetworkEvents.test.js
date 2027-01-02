/*
 * The address check beside a broken container, with the list, the records and the
 * addresses faked (node --test --experimental-test-module-mocks).
 */
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';

import * as networking from '../../networking/index.js';
import { createEmitter } from '../../base/index.js';

const listChange = createEmitter('list', () => null);
const url = (path) => new URL(path, import.meta.url).href;
mock.module(url('./containerManagerList.js'), { exports: { subscribeContainerListChange: listChange.subscribe, listContainers: assert.fail } });
mock.module(url('./containerManagerConfigIo.js'), {
  exports: { readContainerConfig: async (name) => ({ name, network: { ip: '192.0.2.10/24' } }), writeContainerConfig: assert.fail },
});
mock.module(url('./containerManagerLifecycle.js'), { exports: { getTaskState: async () => ({ status: 'RUNNING', pid: 1 }) } });
mock.module(url('../../networking/index.js'), {
  exports: { ...networking, ipv4CidrFromProcFibTrie: async () => '192.0.2.10/24', ipv6GlobalCidrFromProcIfInet6: async () => null },
});

const { containerState } = await import('./containerManagerConnection.js');
const { subscribeContainerNetworkChange } = await import('./containerManagerNetworkEvents.js');

test('a running container that breaks is off the network events until its record is repaired; the others are followed', async () => {
  containerState.watchEvents = true;
  const told = [];
  subscribeContainerNetworkChange((name, snapshot) => { told.push(`${name} ${snapshot ? snapshot.ip : 'off'}`); });
  const running = (name) => ({ name, state: 'running' });
  /** What the check tells once the list is this one. */
  const after = async (...list) => {
    told.length = 0;
    listChange.emit(list);
    for (let i = 0; i < 20; i += 1) await nextTurn();
    return told.slice();
  };
  assert.deepEqual(await after(running('web')), ['web 192.0.2.10/24']);
  assert.deepEqual(await after({ name: 'web', state: 'broken' }, running('api')), ['web off', 'api 192.0.2.10/24']);
  assert.deepEqual(await after(running('web'), running('api')), ['web 192.0.2.10/24']);
});
