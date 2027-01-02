/*
 * The overview's projection, with what it gathers mocked (node --test
 * --experimental-test-module-mocks): a container's address is its address,
 * without the mask container.json keeps it with, running or not.
 */
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';

import { createAppError } from './appErrors.js';

const containers = [
  { summary: { name: 'web', state: 'running', image: 'nginx:1.27' }, config: { network: { ip: '192.168.1.20/24', interface: 'br0' } } },
  { summary: { name: 'worker', state: 'stopped', image: 'worker:v3' }, config: { network: { ip: '192.168.1.21/24', interface: 'br0' } } },
  { summary: { name: 'fresh', state: 'stopped', image: 'nginx:1.27' }, config: { network: { interface: 'br0' } } },
];

/** The containers whose record cannot be read, whatever the list still says of them. */
const broken = new Set();

const mockModule = (path, exports) => mock.module(new URL(path, import.meta.url).href, { exports });
mockModule('./settings.js', { getSettings: async () => ({ serverName: 'Lab', sections: [] }) });
mockModule('./wispUpdate.js', { getCurrentVersion: () => '3.0.0' });
mockModule('./vmManager/index.js', {
  getHostInfo: async () => ({ hostname: 'lab', kernel: '6.8.0', primaryAddress: '192.168.1.5', uptimeSeconds: 1 }),
  listVMs: async () => [],
  getGuestNetwork: async () => ({ ip: null, hostname: null }),
});
mockModule('./containerManager/index.js', {
  listContainers: async () => containers.map((c) => c.summary),
  getContainerConfig: async (name) => {
    if (broken.has(name)) throw createAppError('PARSE_ERROR', `The configuration of container "${name}" is not valid JSON`);
    return containers.find((c) => c.summary.name === name).config;
  },
  brokenContainerRow: (name, err) => ({ name, state: 'broken', error: err.message }),
  isContainerRecordUnreadable: (err) => err.code === 'PARSE_ERROR',
});
mockModule('./networking/index.js', { listHostBridges: async () => ['br0'] });
mockModule('./hostCertificateStore.js', { getHeldCertificateSummary: async () => null });
const runners = [{
  name: 'bench', image: 'localhost/bench:1',
  runsOn: [{ name: 'brave-otter', label: null, state: 'running', startedAt: '2026-12-21T10:00:00.000Z', ip: '192.168.1.87', mdnsHostname: 'bench-brave-otter.local' }],
}];
mockModule('./runners/index.js', { listRunnersForOverview: async () => runners });

const { buildDeploymentOverview } = await import('./deploymentOverview.js');

test("a container's ip and lastKnownIp are bare addresses, without the stored mask", async () => {
  const byName = Object.fromEntries((await buildDeploymentOverview()).containers.map((c) => [c.name, c]));
  assert.equal(byName.web.ip, '192.168.1.20');
  assert.equal('lastKnownIp' in byName.web, false);
  assert.equal(byName.worker.ip, null);
  assert.equal(byName.worker.lastKnownIp, '192.168.1.21');
  assert.equal(byName.fresh.lastKnownIp, null);
});

test('each runner is listed with its runs that are on and their addresses', async () => {
  assert.deepEqual((await buildDeploymentOverview()).runners, runners);
});

test('a broken container is its name, its state and the reason, and every other is as it is', async () => {
  const whole = (await buildDeploymentOverview()).containers;
  broken.add('worker');
  const { containers: listed } = await buildDeploymentOverview();
  broken.clear();
  assert.deepEqual(listed, whole.map((c) => (c.name !== 'worker' ? c : {
    name: 'worker', state: 'broken', error: 'The configuration of container "worker" is not valid JSON',
  })));
});
