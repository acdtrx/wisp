/*
 * A run's life against a fake containerd (node --test
 * --experimental-test-module-mocks): what the start gives the task, the pool
 * address it takes and gives back, its record from `starting` to `ended`,
 * a start that fails, a stop and a kill, and what Wisp's start does with runs
 * a restart left on.
 */
import { after, before, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tasks = new Map(); // id → { status, pid, exitStatus, waiters: [], opts, signals: [] }
const removed = [];
const published = new Map();
let imageDigest = 'sha256:abc';
let startFailure = null;
let termExits = true;

function exitTask(id, code) {
  const t = tasks.get(id);
  if (!t || t.status === 'STOPPED') return;
  t.status = 'STOPPED';
  t.exitStatus = code;
  for (const w of t.waiters.splice(0)) w();
}

const containerManager = {
  validateEnvPatch: () => {},
  applyEnvPatch: () => false,
  getImageDigest: async () => imageDigest,
  readLogFileTail: async () => ({ lines: [], totalSize: 0 }),
  readLogFileHistory: async () => ({ lines: [], offset: 0 }),
  followLogFile: () => ({ stop() {} }),
  startOneOffTask: async (opts) => {
    if (tasks.has(opts.id)) {
      const err = new Error('exists');
      err.code = 'CONTAINER_EXISTS';
      throw err;
    }
    if (startFailure) throw startFailure;
    tasks.set(opts.id, { status: 'RUNNING', pid: 4000 + tasks.size, exitStatus: null, waiters: [], opts, signals: [] });
    return { pid: tasks.get(opts.id).pid, ip: '10.0.0.5/24' };
  },
  getOneOffTaskLabels: async (id) => tasks.get(id)?.opts.labels ?? null,
  getOneOffTask: async (id) => {
    const t = tasks.get(id);
    return t ? { status: t.status, pid: t.pid, exitStatus: t.exitStatus, exitedAt: t.status === 'STOPPED' ? new Date() : null } : null;
  },
  waitForOneOffTask: (id, { signal }) => new Promise((resolve, reject) => {
    const t = tasks.get(id);
    if (!t || t.status === 'STOPPED') return resolve({ exitStatus: t?.exitStatus ?? 0, exitedAt: new Date() });
    t.waiters.push(() => resolve({ exitStatus: t.exitStatus, exitedAt: new Date() }));
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  }),
  signalOneOffTask: async (id, sig) => {
    const t = tasks.get(id);
    if (!t) return;
    t.signals.push(sig);
    if (sig === 'SIGKILL') exitTask(id, 137);
    else if (termExits) exitTask(id, 143);
  },
  readOneOffTaskUsage: async () => ({ cpuSeconds: 5.1, memoryPeakBytes: 210_000_000, oomKills: 0 }),
  removeOneOffTask: async (id) => {
    removed.push(id);
    tasks.delete(id);
  },
};

mock.module(new URL('../containerManager/index.js', import.meta.url).href, { exports: containerManager });
mock.module(new URL('../networking/index.js', import.meta.url).href, {
  exports: {
    getDefaultContainerParentBridge: async () => 'br0',
    ipv4CidrFromProcFibTrie: async () => '10.0.0.5/24',
    ipv6GlobalCidrFromProcIfInet6: async () => null,
  },
});
mock.module(new URL('../mdns/index.js', import.meta.url).href, {
  exports: {
    registerAddress: async (key, host, ip) => { published.set(key, { host, ip }); return `${host}.local`; },
    deregisterAddress: async (key) => { published.delete(key); },
    sanitizeHostname: (s) => s.toLowerCase(),
    stripCidr: (s) => (s ? String(s).split('/')[0] : ''),
  },
});

const dir = mkdtempSync(path.join(tmpdir(), 'wisp-runs-test-'));
let lifecycle;
let store;

before(async () => {
  writeFileSync(path.join(dir, 'machine-id'), '0123456789abcdef0123456789abcdef\n');
  const { setMachineIdPath } = await import('./macPool.js');
  setMachineIdPath(path.join(dir, 'machine-id'));
  const { setRunnersRoot, makeRunnerDir, writeRunner, readRun, writeRun } = await import('./runnerStore.js');
  setRunnersRoot(path.join(dir, 'runners'));
  store = { makeRunnerDir, writeRunner, readRun, writeRun };
  const { createRun, stopRun, killRun, detachRuns, isRunOn } = await import('./runLifecycle.js');
  lifecycle = { createRun, stopRun, killRun, detachRuns, isRunOn };
});

after(() => {
  lifecycle.detachRuns();
  rmSync(dir, { recursive: true, force: true });
});

let runnerCount = 0;
let runner;

beforeEach(async () => {
  imageDigest = 'sha256:abc';
  startFailure = null;
  termExits = true;
  runnerCount += 1;
  runner = {
    name: `r${runnerCount}`,
    image: 'docker.io/library/busybox:latest',
    command: ['sh', '-c', 'echo hi'],
    env: { FROM_RUNNER: { value: 'yes' } },
    cpuLimit: null,
    memoryLimitMiB: 64,
    network: { interface: 'br0' },
    folders: [{ name: 'spec', containerPath: '/spec', keep: false }, { name: 'output', containerPath: '/output', keep: true }],
    stopGraceSeconds: 1,
    keepRuns: 20,
    createdAt: new Date().toISOString(),
  };
  await store.makeRunnerDir(runner.name);
  await store.writeRunner(runner.name, runner);
});

async function until(what, predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const recordOf = (run) => store.readRun(runner.name, run);
const stateIs = (run, state) => async () => {
  const r = await recordOf(run);
  return r.state === state ? r : null;
};
const taskOf = (record) => tasks.get(`run-${record.network.mac.replaceAll(':', '')}`);

test('a run starts with the runner\'s settings, its name as hostname, and ends exited with its code', async () => {
  const name = await lifecycle.createRun(runner, { label: 'x', env: { A: 'b' }, input: null });
  assert.match(name, /^[a-z]+-[a-z]+$/);
  const starting = await recordOf(name);
  assert.equal(starting.label, 'x');
  assert.deepEqual(starting.env, { A: 'b' });

  const running = await until('running', stateIs(name, 'running'));
  assert.equal(running.network.ip, '10.0.0.5');
  assert.equal(running.imageDigest, 'sha256:abc');
  assert.equal(running.mdnsHostname, `${runner.name}-${name}.local`);
  const task = taskOf(running);
  assert.equal(task.opts.hostname, name);
  assert.deepEqual(task.opts.env, { FROM_RUNNER: 'yes', A: 'b' });
  assert.equal(task.opts.memoryLimitMiB, 64);
  assert.deepEqual(task.opts.binds.map((b) => b.containerPath), ['/spec', '/output']);
  assert.ok(existsSync(path.join(dir, 'runners', runner.name, 'runs', name, 'folders', 'spec')));
  assert.ok(published.has(`runner/${runner.name}/${name}`));

  exitTask(task.opts.id, 3);
  const ended = await until('ended', stateIs(name, 'ended'));
  assert.equal(ended.outcome, 'exited');
  assert.equal(ended.exitCode, 3);
  assert.ok(ended.endedAt);
  assert.deepEqual(ended.usage, { cpuSeconds: 5.1, memoryPeakBytes: 210_000_000, oomKills: 0 });
  assert.equal(ended.mdnsHostname, null);
  assert.equal(published.has(`runner/${runner.name}/${name}`), false);
  assert.ok(removed.includes(task.opts.id));
  // The folder that is not kept is gone; the kept one stays.
  assert.equal(existsSync(path.join(dir, 'runners', runner.name, 'runs', name, 'folders', 'spec')), false);
  assert.ok(existsSync(path.join(dir, 'runners', runner.name, 'runs', name, 'folders', 'output')));
});

test('one run at a time, five times over, uses one address; two at once use two', async () => {
  const macs = new Set();
  for (let i = 0; i < 5; i++) {
    const name = await lifecycle.createRun(runner, {});
    const running = await until('running', stateIs(name, 'running'));
    macs.add(running.network.mac);
    exitTask(taskOf(running).opts.id, 0);
    await until('ended', stateIs(name, 'ended'));
  }
  assert.equal(macs.size, 1);

  const a = await lifecycle.createRun(runner, {});
  const b = await lifecycle.createRun(runner, {});
  const [ra, rb] = await Promise.all([until('a running', stateIs(a, 'running')), until('b running', stateIs(b, 'running'))]);
  assert.notEqual(ra.network.mac, rb.network.mac);
  assert.ok(macs.has(ra.network.mac) || macs.has(rb.network.mac));
  exitTask(taskOf(ra).opts.id, 0);
  exitTask(taskOf(rb).opts.id, 0);
  await until('both ended', async () => (await recordOf(a)).state === 'ended' && (await recordOf(b)).state === 'ended');
});

test('an address whose id containerd holds for something else is passed over', async () => {
  const name = await lifecycle.createRun(runner, {});
  const first = await until('running', stateIs(name, 'running'));
  const id = taskOf(first).opts.id;
  exitTask(id, 0);
  await until('ended', stateIs(name, 'ended'));
  // A container of someone else's now holds the first address's id.
  tasks.set(id, { status: 'RUNNING', pid: 1, exitStatus: null, waiters: [], opts: { labels: {} }, signals: [] });
  const next = await lifecycle.createRun(runner, {});
  const running = await until('running', stateIs(next, 'running'));
  assert.notEqual(running.network.mac, first.network.mac);
  exitTask(taskOf(running).opts.id, 0);
  await until('ended', stateIs(next, 'ended'));
  tasks.delete(id);
});

test('a start that fails after the run was named ends it failed, with the error', async () => {
  imageDigest = null;
  const name = await lifecycle.createRun(runner, {});
  const ended = await until('ended', stateIs(name, 'ended'));
  assert.equal(ended.outcome, 'failed');
  assert.equal(ended.exitCode, null);
  assert.equal(ended.error.error, 'CONTAINER_IMAGE_NOT_FOUND');

  imageDigest = 'sha256:abc';
  const { createAppError } = await import('../appErrors.js');
  startFailure = createAppError('CONTAINERD_ERROR', 'containerd create failed', 'exec: "nope": executable file not found');
  const other = await lifecycle.createRun(runner, {});
  const failed = await until('ended', stateIs(other, 'ended'));
  assert.equal(failed.outcome, 'failed');
  assert.equal(failed.error.error, 'CONTAINERD_ERROR');
});

test('a stop sends SIGTERM and records stopRequestedAt; one that ignores it is killed after the grace, stopped', async () => {
  const name = await lifecycle.createRun(runner, {});
  await until('running', stateIs(name, 'running'));
  termExits = false;
  await lifecycle.stopRun(runner, name);
  const stopping = await recordOf(name);
  assert.ok(stopping.stopRequestedAt);
  assert.equal(stopping.state, 'running');
  const task = taskOf(stopping);
  assert.deepEqual(task.signals, ['SIGTERM']);
  // A second stop changes nothing.
  await lifecycle.stopRun(runner, name);
  assert.deepEqual(task.signals, ['SIGTERM']);
  const ended = await until('ended', stateIs(name, 'ended'), 4000);
  assert.deepEqual(task.signals, ['SIGTERM', 'SIGKILL']);
  assert.equal(ended.outcome, 'stopped');
  assert.equal(ended.exitCode, 137);
  await assert.rejects(lifecycle.stopRun(runner, name), { code: 'RUNNER_RUN_NOT_ON' });
  await assert.rejects(lifecycle.killRun(runner, name), { code: 'RUNNER_RUN_NOT_ON' });
});

test('a kill while a stop waits ends the run killed', async () => {
  const name = await lifecycle.createRun(runner, {});
  await until('running', stateIs(name, 'running'));
  termExits = false;
  await lifecycle.stopRun(runner, name);
  await lifecycle.killRun(runner, name);
  const ended = await until('ended', stateIs(name, 'ended'));
  assert.equal(ended.outcome, 'killed');
  assert.equal(ended.exitCode, 137);
});

test('at Wisp\'s start: a run whose task ended is exited with its code, one whose task is gone interrupted, one starting interrupted', async () => {
  const base = {
    label: null, outcome: null, exitCode: null, error: null, startedAt: new Date().toISOString(), endedAt: null,
    stopRequestedAt: null, image: runner.image, imageDigest: 'sha256:abc', command: null, cpuLimit: null, memoryLimitMiB: null,
    folders: runner.folders, env: {}, input: null, mdnsHostname: null, usage: null, outputFetchedAt: null,
  };
  const make = async (name, state, mac) => {
    mkdirSync(path.join(dir, 'runners', runner.name, 'runs', name, 'folders', 'spec'), { recursive: true });
    mkdirSync(path.join(dir, 'runners', runner.name, 'runs', name, 'folders', 'output'), { recursive: true });
    await store.writeRun(runner.name, name, { ...base, name, state, network: { interface: 'br0', mac, ip: '10.0.0.9', ip6: null } });
  };
  await make('ended-alone', 'running', '0a:00:00:00:00:01');
  tasks.set('run-0a0000000001', { status: 'STOPPED', pid: 9, exitStatus: 7, waiters: [], opts: {}, signals: [] });
  await make('host-rebooted', 'running', '0a:00:00:00:00:02');
  await make('cut-start', 'starting', '0a:00:00:00:00:03');
  await make('still-on', 'running', '0a:00:00:00:00:04');
  tasks.set('run-0a0000000004', { status: 'RUNNING', pid: 10, exitStatus: null, waiters: [], opts: {}, signals: [] });

  const { reconcileRunsAtBoot } = await import('./runnerBoot.js');
  await reconcileRunsAtBoot();

  const exited = await until('exited', stateIs('ended-alone', 'ended'));
  assert.equal(exited.outcome, 'exited');
  assert.equal(exited.exitCode, 7);
  assert.ok(exited.usage);
  const interrupted = await until('interrupted', stateIs('host-rebooted', 'ended'));
  assert.equal(interrupted.outcome, 'interrupted');
  assert.equal(interrupted.exitCode, null);
  assert.equal(interrupted.usage, null);
  assert.ok(existsSync(path.join(dir, 'runners', runner.name, 'runs', 'host-rebooted', 'folders', 'output')));
  assert.equal(existsSync(path.join(dir, 'runners', runner.name, 'runs', 'host-rebooted', 'folders', 'spec')), false);
  const cut = await until('cut', stateIs('cut-start', 'ended'));
  assert.equal(cut.outcome, 'interrupted');
  // The run still on is followed again, its name published again, and ends when its task does.
  assert.equal((await recordOf('still-on')).state, 'running');
  assert.ok(published.has(`runner/${runner.name}/still-on`));
  assert.ok(lifecycle.isRunOn(runner.name, 'still-on'));
  exitTask('run-0a0000000004', 0);
  const later = await until('still-on ended', stateIs('still-on', 'ended'));
  assert.equal(later.outcome, 'exited');
});
