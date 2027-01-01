/*
 * A start's check, in the request and in the job, against a stand-in libvirt.
 */
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

import { connectionState } from './vmManagerConnection.js';
import { assertVMState, startVM } from './vmManagerLifecycle.js';

const PATH = '/org/libvirt/QEMU/domain/_1';
let state;
let created;

beforeEach(() => {
  created = 0;
  connectionState.connectIface = { DomainLookupByName: async () => PATH };
  connectionState.domainProxyCache.set(PATH, {
    iface: { GetState: async () => [state, 0], Create: async () => { created += 1; } },
    props: { Get: async () => true },
  });
});

test('only a VM that is shut off is started; a paused one is told to be resumed', async () => {
  for (const [code, message] of [[1, /already on/], [3, /is paused: resume it/], [4, /already on/], [7, /already on/]]) {
    state = code;
    await assert.rejects(assertVMState('v', 'start'), { code: 'VM_ALREADY_RUNNING', message });
    await assert.rejects(startVM('v'), { code: 'VM_ALREADY_RUNNING', message });
  }
  assert.equal(created, 0);
  state = 5;
  await assertVMState('v', 'start');
  await startVM('v');
  assert.equal(created, 1);
});
