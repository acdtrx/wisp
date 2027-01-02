/*
 * A bridge's delete is refused while a workload of any kind is on it, with the
 * managers and the runners mocked (node --test --experimental-test-module-mocks).
 */
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';

import { createAppError } from './appErrors.js';

const mockModule = (path, exports) => mock.module(new URL(path, import.meta.url).href, { exports });

let vms = {};
let containers = {};
let runners = {};
mockModule('./vmManager/index.js', {
  listVMs: async () => Object.keys(vms).map((name) => ({ name })),
  getVMConfig: async (name) => ({ nics: [{ type: 'bridge', source: vms[name] }] }),
});
mockModule('./containerManager/index.js', {
  listContainers: async () => Object.keys(containers).map((name) => ({ name })),
  getContainerConfig: async (name) => {
    if (containers[name] === null) throw createAppError('PARSE_ERROR', `The configuration of container "${name}" is not valid JSON`);
    return { network: { interface: containers[name] } };
  },
});
mockModule('./runners/index.js', {
  listRunnersOnBridge: async (bridge) => Object.keys(runners).filter((name) => runners[name] === bridge),
});

const { assertBridgeNotInUse } = await import('./networkBridgeUsage.js');

test('a bridge no workload is on may be deleted', async () => {
  vms = { win: 'br0' };
  containers = { web: 'br0' };
  runners = { build: 'br0' };
  await assertBridgeNotInUse('br0-vlan20');
});

test('a bridge a VM, a container or a runner is on is NETWORK_BRIDGE_IN_USE, naming it', async () => {
  for (const [kind, on] of [['VMs', { vms: { win: 'br0-vlan20' } }], ['Containers', { containers: { web: 'br0-vlan20' } }], ['Runners', { runners: { build: 'br0-vlan20' } }]]) {
    ({ vms = {}, containers = {}, runners = {} } = on);
    const [name] = Object.keys(Object.values(on)[0]);
    await assert.rejects(
      assertBridgeNotInUse('br0-vlan20'),
      (err) => err.code === 'NETWORK_BRIDGE_IN_USE' && err.raw === `${kind}: ${name}`,
      kind,
    );
  }
});

test('while a container is broken no bridge may be deleted, and the refusal names it', async () => {
  vms = {};
  containers = { web: 'br0', bad: null };
  runners = {};
  await assert.rejects(assertBridgeNotInUse('br0-vlan20'), (err) => err.code === 'PARSE_ERROR'
    && err.message === 'Cannot tell whether bridge "br0-vlan20" is in use: The configuration of container "bad" is not valid JSON');
});
