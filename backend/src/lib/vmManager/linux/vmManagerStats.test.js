/*
 * The VM read's guest network and the stats stream's rates, with libvirt faked: the connection and the VM
 * list are mocked (node --test --experimental-test-module-mocks), so the saved
 * configuration and the guest agent's answers are the test's. The guest is
 * asked only while the VM runs with the agent, at most once per 30 s, through
 * the cache the stats stream fills too.
 */
import { beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';

import { vmError } from '../vmManagerShared.js';

/** The faked VMs, by name: their saved configuration, and their guest agent. */
const vms = new Map();
const agentCalls = [];
/** The calls to a hung or slow agent, each ended by the test: failed as the call's bound would, or answered. */
const hung = [];
const SLOW_GUEST = { ip: '192.168.1.20', hostname: 'slow' };

/** An agent call: its answer, a refusal with no agent, or a wait the test ends. */
function agentAnswer(vm, answer) {
  if (vm.agent === 'hang') {
    return new Promise((resolve, reject) => { hung.push(() => reject(new Error('libvirt call timed out after 30000 ms'))); });
  }
  if (vm.agent === 'slow') return new Promise((resolve) => { hung.push(() => resolve(answer(SLOW_GUEST))); });
  if (!vm.agent) return Promise.reject(new Error('Guest agent is not responding: QEMU guest agent is not connected'));
  return Promise.resolve(answer(vm.agent));
}

function agentOf(name) {
  return {
    InterfaceAddresses: () => {
      agentCalls.push(name);
      return agentAnswer(vms.get(name), (a) => [['lo', '', [[0, '127.0.0.1', 8]]], ['enp1s0', '52:54:00:00:00:01', [[0, a.ip, 24]]]]);
    },
    GetHostname: () => agentAnswer(vms.get(name), (a) => a.hostname),
  };
}

const url = (path) => new URL(path, import.meta.url).href;
mock.module(url('./vmManagerConnection.js'), {
  exports: {
    connectionState: { prevVMStats: new Map(), vmStartTimes: new Map(), domainSubscriptions: new Map(), logger: null },
    vmError,
    unwrapVariant: (v) => v,
    unwrapDict: (v) => v,
    getDomainXML: async () => '',
    getDomainObjAndIface: async (path) => {
      const name = path.split('/').pop();
      return { iface: { GetStats: async () => vms.get(name).stats ?? {}, GetState: async () => [vms.get(name).config.stateCode] }, agentIface: agentOf(name) };
    },
    subscribeAgentEvent: () => () => {},
    attachDomainSubscription: async () => {},
    detachDomainSubscription: () => {},
  },
});
mock.module(url('./vmManagerList.js'), {
  exports: {
    getVMConfig: async (name) => {
      if (!vms.has(name)) throw vmError('VM_NOT_FOUND', `VM "${name}" not found`);
      return { _hostdevs: [], ...vms.get(name).config };
    },
    resolveVM: async (name) => {
      if (!vms.has(name)) throw vmError('VM_NOT_FOUND', `VM "${name}" not found`);
      return `/org/libvirt/domain/${name}`;
    },
    subscribeVMListChange: () => () => {},
    getCachedStaleBinary: () => false,
    getCachedVcpus: (name) => vms.get(name)?.config.vcpus,
    getCachedGuestAgent: (name) => vms.get(name)?.config.guestAgent ?? false,
    getCachedStateCode: (name) => vms.get(name)?.config.stateCode,
    getCachedDomainPath: () => undefined,
    getCachedStartedAt: (name) => vms.get(name)?.config.startedAt,
  },
});
mock.module(url('./vmManagerXml.js'), { exports: { parseVMFromXML: () => null } });

const { getVMDetail, getVMStats, getGuestNetwork } = await import('./vmManagerStats.js');

let n = 0;
/** A VM of a name of its own (the cache outlives a test), in state `stateCode`. */
function define({ stateCode = 1, guestAgent = true, agent = { ip: '192.168.1.10', hostname: 'guest' } } = {}) {
  n += 1;
  const name = `vm-${n}`;
  const startedAt = stateCode === 5 ? null : 1768392000000;
  vms.set(name, { config: { name, state: 'x', stateCode, vcpus: 2, guestAgent, startedAt }, agent });
  return name;
}

beforeEach(() => {
  agentCalls.length = 0;
  hung.length = 0;
  mock.timers.reset();
});

test("a running VM with the agent reads its guest's address and name, and when it started", async () => {
  const name = define();
  const vm = await getVMDetail(name);
  assert.deepEqual(vm.guestNetwork, { ip: '192.168.1.10', hostname: 'guest' });
  assert.equal(vm.startedAt, 1768392000000);
  assert.equal('_hostdevs' in vm, false);
});

test('a VM that is off, paused or has no agent reads nulls, and the guest is not asked', async () => {
  for (const vm of [define({ stateCode: 5 }), define({ stateCode: 3 }), define({ guestAgent: false })]) {
    assert.deepEqual((await getVMDetail(vm)).guestNetwork, { ip: null, hostname: null });
  }
  assert.deepEqual(agentCalls, []);
  assert.equal((await getVMDetail(define({ stateCode: 5 }))).startedAt, null);
});

test('a guest that does not answer reads nulls, never a failed read', async () => {
  const name = define({ agent: null });
  assert.deepEqual((await getVMDetail(name)).guestNetwork, { ip: null, hostname: null });
});

test('the guest is asked at most once per 30 s, by the read and the stats stream together', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const name = define();
  await getVMStats(name);
  await getVMDetail(name);
  await getVMDetail(name);
  assert.equal(agentCalls.length, 1);

  vms.get(name).agent = { ip: '192.168.1.99', hostname: 'renamed' };
  mock.timers.tick(29_000);
  assert.equal((await getVMDetail(name)).guestNetwork.ip, '192.168.1.10');
  mock.timers.tick(1_000);
  assert.deepEqual((await getVMDetail(name)).guestNetwork, { ip: '192.168.1.99', hostname: 'renamed' });
  assert.equal(agentCalls.length, 2);
  assert.equal((await getVMStats(name)).guestIp, '192.168.1.99');
  assert.equal(agentCalls.length, 2);
});

test('readers that come while the guest is asked share the one question', async () => {
  const name = define({ agent: 'hang' });
  const reads = [getVMDetail(name), getVMStats(name), getGuestNetwork(name), getVMDetail(name)];
  while (hung.length < 2) await new Promise(setImmediate); // the one question's two calls
  assert.equal(agentCalls.length, 1);
  vms.get(name).agent = { ip: '192.168.1.10', hostname: 'guest' };
  for (const fail of hung) fail();
  const [detail, stats, net] = await Promise.all(reads);
  assert.deepEqual(detail.guestNetwork, { ip: null, hostname: null });
  assert.equal(stats.guestIp, undefined);
  assert.deepEqual(net, { ip: null, hostname: null });
  assert.equal(agentCalls.length, 1);
});

/** Whether `promise` has settled, once what is ready has run. */
async function settled(promise) {
  let done = false;
  promise.then(() => { done = true; });
  await new Promise(setImmediate);
  return done;
}

test('a read waits 2 s for the guest, then answers nulls; readers that come after are answered at once', async () => {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const name = define({ agent: 'hang' });
  const first = getVMDetail(name);
  while (hung.length < 2) await new Promise(setImmediate);
  mock.timers.tick(1_500);
  const joined = getGuestNetwork(name); // shares what is left of the wait
  mock.timers.tick(499);
  assert.equal(await settled(first), false);
  mock.timers.tick(1);
  assert.deepEqual((await first).guestNetwork, { ip: null, hostname: null });
  assert.deepEqual(await joined, { ip: null, hostname: null });

  assert.deepEqual((await getVMDetail(name)).guestNetwork, { ip: null, hostname: null });
  assert.deepEqual((await getVMStats(name)).guestAgent, { connected: false });
  assert.deepEqual(await getGuestNetwork(name), { ip: null, hostname: null });
  assert.equal(agentCalls.length, 1);
});

test('an answer that comes after the wait is kept, and the next read has it', async () => {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const name = define({ agent: 'slow' });
  const first = getVMDetail(name);
  while (hung.length < 2) await new Promise(setImmediate);
  mock.timers.tick(2_000);
  assert.deepEqual((await first).guestNetwork, { ip: null, hostname: null });

  mock.timers.tick(3_000);
  for (const answer of hung) answer();
  await new Promise(setImmediate);
  assert.deepEqual((await getVMDetail(name)).guestNetwork, { ip: '192.168.1.20', hostname: 'slow' });
  assert.equal((await getVMStats(name)).guestIp, '192.168.1.20');
  assert.equal(agentCalls.length, 1);
});

test('a guest that hangs is asked again 30 s after its question ends: its nulls are kept like an answer', async () => {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const name = define({ agent: 'hang' });
  const first = getVMDetail(name);
  while (hung.length < 2) await new Promise(setImmediate);
  mock.timers.tick(30_000); // the call's bound runs out
  for (const fail of hung) fail();
  await new Promise(setImmediate);
  assert.deepEqual((await first).guestNetwork, { ip: null, hostname: null });

  mock.timers.tick(29_000);
  assert.deepEqual((await getVMDetail(name)).guestNetwork, { ip: null, hostname: null });
  await getVMStats(name);
  assert.equal(agentCalls.length, 1);

  vms.get(name).agent = { ip: '192.168.1.10', hostname: 'guest' };
  mock.timers.tick(1_000);
  assert.deepEqual((await getVMDetail(name)).guestNetwork, { ip: '192.168.1.10', hostname: 'guest' });
  assert.equal(agentCalls.length, 2);
});

test('an unknown VM is VM_NOT_FOUND', async () => {
  await assert.rejects(getVMDetail('gone'), { code: 'VM_NOT_FOUND' });
});

test('the first sample of a running VM, or after a pause in watching, has no rates; the next has those of the time between, a real 0 too', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const name = define({ guestAgent: false });
  const counters = (cpuSec, rd, tx) => ({
    'cpu.time': cpuSec * 1e9,
    'block.count': 1, 'block.0.rd.bytes': rd * 1048576, 'block.0.wr.bytes': 7,
    'net.count': 1, 'net.0.rx.bytes': 7, 'net.0.tx.bytes': tx * 1048576,
  });
  vms.get(name).stats = counters(100, 50, 20);
  const first = await getVMStats(name);
  assert.deepEqual([first.active, first.cpu, first.disk, first.net], [
    true, { percent: null }, { readMBs: null, writeMBs: null }, { rxMBs: null, txMBs: null },
  ]);

  mock.timers.tick(5_000);
  vms.get(name).stats = counters(102, 60, 21);
  const next = await getVMStats(name);
  assert.deepEqual([next.cpu, next.disk, next.net], [
    { percent: 20 }, { readMBs: 2, writeMBs: 0 }, { rxMBs: 0, txMBs: 0.2 },
  ]);

  mock.timers.tick(3_600_000); // a pause in watching: never the hour's average
  const back = await getVMStats(name);
  assert.deepEqual([back.cpu, back.disk, back.net], [first.cpu, first.disk, first.net]);
});
