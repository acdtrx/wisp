/*
 * A run's life against a fake containerd (node --test
 * --experimental-test-module-mocks): what the start gives the task, the pool
 * address it takes and gives back, its record from `starting` to `ended`,
 * a start that fails, a stop and a kill, and what Wisp's start does with runs
 * a restart left on.
 */
import { after, before, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const tasks = new Map(); // id → { status, pid, exitStatus, waiters: [], opts, signals: [] }
const removed = [];
const published = new Map();
let imageDigest = 'sha256:abc';
let startFailure = null;
/** The directory the image's process starts in. */
let imageWorkingDir = '/';
let termExits = true;
/** When set, a start waits for it before it makes its task (a launch Wisp's stop cuts). */
let startGate = null;
/** When set, a start that has made its task waits for it before it answers (`reached`): the process runs, and Wisp does not know it yet. */
let startAnswerGate = null;
/** How many times a task's state was read. */
let taskReads = 0;
/** When set, reading an ended run's usage waits for it: the end is held while it is recorded. */
let usageGate = null;
/** When set, publishing a run's name waits for it: the launch is held after its task runs. */
let publishGate = null;
/** When set, containerd answers no call about a task. */
let containerdDown = false;
/** When set, a removal waits for it once begun (`reached`): what it removes is still there. */
let removeGate = null;
/** When set, containerd refuses to delete a task: the removal leaves everything of it. */
let removeFails = false;
const usageReads = [];
const strayNetns = new Set();

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

/** The process ends, but containerd has not told the wait yet. */
function exitQuietly(id, code) {
  const t = tasks.get(id);
  if (!t || t.status === 'STOPPED') return;
  t.status = 'STOPPED';
  t.exitStatus = code;
  t.exitedAt = new Date();
}

/** containerd tells the wait the process ended. */
function tellExit(id) {
  for (const w of tasks.get(id)?.waiters.splice(0) ?? []) w();
}

function exitTask(id, code) {
  exitQuietly(id, code);
  tellExit(id);
}

function assertContainerdUp() {
  if (containerdDown) throw Object.assign(new Error('containerd is not reachable'), { code: 'NO_CONTAINERD' });
}

const containerManager = {
  assertContainerdConnected: () => assertContainerdUp(),
  validateEnvPatch: () => {},
  applyEnvPatch: () => false,
  getImageDigest: async () => imageDigest,
  readLogFileTail: async () => ({ lines: [], totalSize: 0 }),
  readLogFileHistory: async () => ({ lines: [], offset: 0 }),
  followLogFile: () => ({ stop() {} }),
  logFileReadStream: () => Readable.from([]),
  startOneOffTask: async (opts) => {
    if (tasks.has(opts.id)) {
      const err = new Error('exists');
      err.code = 'CONTAINER_EXISTS';
      throw err;
    }
    if (startFailure) throw startFailure;
    if (startGate) await startGate.promise;
    await opts.prepareWorkingDir(imageWorkingDir);
    opts.signal?.throwIfAborted();
    tasks.set(opts.id, { status: 'RUNNING', pid: 4000 + tasks.size, exitStatus: null, waiters: [], opts, signals: [] });
    if (startAnswerGate) {
      startAnswerGate.reached.resolve();
      await startAnswerGate.open.promise;
    }
    return { pid: tasks.get(opts.id).pid, ip: '10.0.0.5/24' };
  },
  getOneOffTaskLabels: async (id) => {
    assertContainerdUp();
    return tasks.get(id)?.opts.labels ?? null;
  },
  getOneOffTask: async (id) => {
    taskReads += 1;
    assertContainerdUp();
    const t = tasks.get(id);
    return t ? { status: t.status, pid: t.pid, exitStatus: t.exitStatus, exitedAt: t.status === 'STOPPED' ? (t.exitedAt ?? null) : null } : null;
  },
  waitForOneOffTask: (id, { signal }) => new Promise((resolve, reject) => {
    const t = tasks.get(id);
    if (!t || t.status === 'STOPPED') return resolve({ exitStatus: t?.exitStatus ?? 0, exitedAt: new Date() });
    // A call whose signal is aborted already is cancelled, in a later turn as any answer is.
    if (signal?.aborted) return setImmediate(() => reject(signal.reason));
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
  readOneOffTaskUsage: async (id) => {
    usageReads.push(id);
    if (usageGate) await usageGate.promise;
    return { cpuSeconds: 5.1, memoryPeakBytes: 210_000_000, oomKills: 0 };
  },
  removeOneOffTask: async (id) => {
    if (removeGate) {
      removeGate.reached.resolve(id);
      await removeGate.open.promise;
    }
    if (removeFails) throw new Error('the task cannot be deleted');
    removed.push(id);
    tasks.delete(id);
    strayNetns.delete(id);
  },
  listOneOffTasks: async () => {
    assertContainerdUp();
    return [...tasks.entries()].map(([id, t]) => ({ id, labels: t.opts.labels ?? {} }));
  },
  listStrayOneOffNetns: async (prefix) => [...strayNetns].filter((n) => n.startsWith(prefix) && !tasks.has(n)),
};

mock.module(new URL('../containerManager/index.js', import.meta.url).href, { exports: containerManager });
mock.module(new URL('../networking/index.js', import.meta.url).href, {
  exports: {
    getDefaultBridge: async () => 'br0',
    ipv4CidrFromProcFibTrie: async () => '10.0.0.5/24',
    ipv6GlobalCidrFromProcIfInet6: async () => null,
  },
});
mock.module(new URL('../mdns/index.js', import.meta.url).href, {
  exports: {
    registerAddress: async (key, host, ip) => {
      if (publishGate) {
        publishGate.reached.resolve();
        await publishGate.open.promise;
      }
      published.set(key, { host, ip });
      return `${host}.local`;
    },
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
  const { createRun, stopRun, killRun, detachRuns, isRunOn, countRunsOn } = await import('./runLifecycle.js');
  lifecycle = { createRun, stopRun, killRun, detachRuns, isRunOn, countRunsOn };
  const { updateRunner } = await import('./runnerStore.js');
  store.updateRunner = updateRunner;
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
  imageWorkingDir = '/';
  termExits = true;
  startGate = null;
  startAnswerGate = null;
  usageGate = null;
  publishGate = null;
  containerdDown = false;
  removeGate = null;
  removeFails = false;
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
// An ended run counts once its handle is gone too: its address is given back after its record ends.
const stateIs = (run, state) => async () => {
  const r = await recordOf(run);
  if (state === 'ended' && lifecycle.isRunOn(runner.name, run)) return null;
  return r.state === state ? r : null;
};
const taskOf = (record) => tasks.get(`run-${record.network.mac.replaceAll(':', '')}`);
const labelsOf = (run, of = runner.name) => ({ 'wisp.runner': of, 'wisp.run': run });
/** A run's record as a stop of Wisp left it. */
async function leaveRun(name, state, mac, fields = {}) {
  mkdirSync(path.join(dir, 'runners', runner.name, 'runs', name, 'folders', 'output'), { recursive: true });
  await store.writeRun(runner.name, name, {
    name, state, label: null, outcome: null, exitCode: null, error: null, startedAt: new Date().toISOString(), endedAt: null,
    stopRequestedAt: null, image: runner.image, imageDigest: 'sha256:abc', command: null, cpuLimit: null, memoryLimitMiB: null,
    stopGraceSeconds: 1, folders: runner.folders, env: {}, input: [], mdnsHostname: null, usage: null,
    network: { interface: 'br0', mac, ip: null, ip6: null }, ...fields,
  });
}
/** A task as a stop of Wisp left it in containerd, of the run `name` of `runner`. */
function leaveTask(id, name, status, fields = {}) {
  tasks.set(id, { status, pid: 20, exitStatus: null, waiters: [], opts: { labels: labelsOf(name) }, signals: [], ...fields });
}
/** Wisp's start before its port opens, then what it does once containerd answers. */
async function takeUpRuns() {
  const { takeUpRunsAtBoot } = await import('./runnerBoot.js');
  await takeUpRunsAtBoot();
}
async function sweepRuns() {
  const { sweepRunsAtBoot } = await import('./runnerBoot.js');
  await sweepRunsAtBoot({ signal: new AbortController().signal });
}
async function startWisp() {
  await takeUpRuns();
  await sweepRuns();
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

test('however a run ends, what its kept folder holds is readable once its record says ended', async () => {
  const folders = (run) => path.join(dir, 'runners', runner.name, 'runs', run, 'folders');
  const leave = (run) => {
    for (const f of ['spec', 'output']) {
      mkdirSync(path.join(folders(run), f, 'closed'), { recursive: true });
      writeFileSync(path.join(folders(run), f, 'closed', 'shut'), 'left', { mode: 0o000 });
      chmodSync(path.join(folders(run), f, 'closed'), 0o000);
    }
  };
  const opened = async (run, outcome) => {
    const seen = [];
    await until('ended', async () => (await recordOf(run)).state === 'ended');
    seen.push((await recordOf(run)).outcome);
    const closed = path.join(folders(run), 'output', 'closed');
    seen.push(statSync(closed).mode & 0o7777, statSync(path.join(closed, 'shut')).mode & 0o7777, existsSync(path.join(folders(run), 'spec')));
    assert.deepEqual(seen, [outcome, 0o500, 0o400, false]);
    chmodSync(closed, 0o755); // so that the test's own files can be removed
    await until('off', () => !lifecycle.isRunOn(runner.name, run));
  };
  const start = async () => {
    const name = await lifecycle.createRun(runner, {});
    const running = await until('running', stateIs(name, 'running'));
    leave(name);
    return [name, taskOf(running).opts.id];
  };
  const [exits, id] = await start();
  exitTask(id, 0);
  await opened(exits, 'exited');
  const [stops] = await start();
  await lifecycle.stopRun(runner.name, stops);
  await opened(stops, 'stopped');
  const [dies] = await start();
  await lifecycle.killRun(runner.name, dies);
  await opened(dies, 'killed');
  startFailure = Object.assign(new Error('no start'), { code: 'INTERNAL_ERROR' });
  const known = [exits, stops, dies];
  const input = {
    parts: [],
    unpack: async () => leave(readdirSync(path.join(dir, 'runners', runner.name, 'runs')).find((name) => !known.includes(name))),
    discard: async () => {},
  };
  const fails = await lifecycle.createRun(runner, { input });
  await opened(fails, 'failed');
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

test('the runs that are on are counted from what Wisp follows: a starting and a running run count, an ended one not', async () => {
  const before = lifecycle.countRunsOn();
  const a = await lifecycle.createRun(runner, {});
  assert.equal(lifecycle.countRunsOn(), before + 1, 'a starting run counts');
  const b = await lifecycle.createRun(runner, {});
  const ra = await until('a running', stateIs(a, 'running'));
  const rb = await until('b running', stateIs(b, 'running'));
  assert.equal(lifecycle.countRunsOn(), before + 2);
  exitTask(taskOf(ra).opts.id, 0);
  await until('a ended', stateIs(a, 'ended'));
  assert.equal(lifecycle.countRunsOn(), before + 1);
  exitTask(taskOf(rb).opts.id, 0);
  await until('b ended', stateIs(b, 'ended'));
  assert.equal(lifecycle.countRunsOn(), before);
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

test('the image\'s working directory inside a folder is there before the task; a file the start sent there fails the run', async () => {
  const folders = (run) => path.join(dir, 'runners', runner.name, 'runs', run, 'folders');
  imageWorkingDir = '/output/a/b';
  const name = await lifecycle.createRun(runner, {});
  const running = await until('running', stateIs(name, 'running'));
  assert.ok(statSync(path.join(folders(name), 'output', 'a', 'b')).isDirectory());
  assert.deepEqual(readdirSync(path.join(folders(name), 'spec')), []);
  exitTask(taskOf(running).opts.id, 0);
  await until('ended', stateIs(name, 'ended'));

  const tasksBefore = tasks.size;
  const input = {
    parts: [{ name: 'output/a', sizeBytes: 1 }],
    unpack: async (folderDir) => { writeFileSync(path.join(folderDir('output'), 'a'), 'x'); },
    discard: async () => {},
  };
  const refused = await lifecycle.createRun(runner, { input });
  const ended = await until('ended', stateIs(refused, 'ended'));
  assert.equal(ended.outcome, 'failed');
  assert.equal(ended.error.error, 'RUNNER_INPUT_UNSAFE');
  assert.match(ended.error.detail, /"output\/a"/);
  assert.equal(tasks.size, tasksBefore, 'no task was made');
  assert.equal(existsSync(path.join(folders(refused), 'spec')), false, 'the folder that is not kept is gone');
});

test('a stop sends SIGTERM and records stopRequestedAt; one that ignores it is killed after the grace, stopped', async () => {
  const name = await lifecycle.createRun(runner, {});
  await until('running', stateIs(name, 'running'));
  termExits = false;
  await lifecycle.stopRun(runner.name, name);
  const stopping = await recordOf(name);
  assert.ok(stopping.stopRequestedAt);
  assert.equal(stopping.state, 'running');
  const task = taskOf(stopping);
  assert.deepEqual(task.signals, ['SIGTERM']);
  // A second stop changes nothing.
  await lifecycle.stopRun(runner.name, name);
  assert.deepEqual(task.signals, ['SIGTERM']);
  const ended = await until('ended', stateIs(name, 'ended'), 4000);
  assert.deepEqual(task.signals, ['SIGTERM', 'SIGKILL']);
  assert.equal(ended.outcome, 'stopped');
  assert.equal(ended.exitCode, 137);
  await assert.rejects(lifecycle.stopRun(runner.name, name), { code: 'RUNNER_RUN_NOT_ON' });
  await assert.rejects(lifecycle.killRun(runner.name, name), { code: 'RUNNER_RUN_NOT_ON' });
});

test('a stop that lands while the launch finishes sends SIGTERM once', async () => {
  publishGate = { reached: deferred(), open: deferred() };
  termExits = false;
  const name = await lifecycle.createRun(runner, {});
  // The task runs and the launch has not come to its own hand-off of a stop yet.
  await publishGate.reached.promise;
  await lifecycle.stopRun(runner.name, name);
  const task = taskOf(await recordOf(name));
  assert.deepEqual(task.signals, ['SIGTERM']);
  publishGate.open.resolve();
  const ended = await until('ended', stateIs(name, 'ended'), 4000);
  assert.deepEqual(task.signals, ['SIGTERM', 'SIGKILL']);
  assert.equal(ended.outcome, 'stopped');
});

test('a stop that lands while containerd starts the task is sent once it runs, and its end is waited for, not asked about over and over', async () => {
  termExits = false;
  startAnswerGate = { reached: deferred(), open: deferred() };
  const name = await lifecycle.createRun(runner, {});
  await startAnswerGate.reached.promise;
  await lifecycle.stopRun(runner.name, name);
  taskReads = 0;
  startAnswerGate.open.resolve();
  const { signals } = taskOf(await until('running', stateIs(name, 'running')));
  const ended = await until('ended', stateIs(name, 'ended'));
  assert.equal(ended.outcome, 'stopped');
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
  assert.ok(taskReads < 10, `its task was read ${taskReads} times in its 1 s of grace`);
});

test('a kill while a stop waits ends the run killed', async () => {
  const name = await lifecycle.createRun(runner, {});
  await until('running', stateIs(name, 'running'));
  termExits = false;
  await lifecycle.stopRun(runner.name, name);
  await lifecycle.killRun(runner.name, name);
  const ended = await until('ended', stateIs(name, 'ended'));
  assert.equal(ended.outcome, 'killed');
  assert.equal(ended.exitCode, 137);
});

test('at Wisp\'s start: a run whose task ended is exited with its code, one whose task is gone interrupted, one starting interrupted', async () => {
  const base = {
    label: null, outcome: null, exitCode: null, error: null, startedAt: new Date().toISOString(), endedAt: null,
    stopRequestedAt: null, image: runner.image, imageDigest: 'sha256:abc', command: null, cpuLimit: null, memoryLimitMiB: null,
    stopGraceSeconds: 1, folders: runner.folders, env: {}, input: [], mdnsHostname: null, usage: null,
  };
  const make = async (name, state, mac) => {
    mkdirSync(path.join(dir, 'runners', runner.name, 'runs', name, 'folders', 'spec'), { recursive: true });
    mkdirSync(path.join(dir, 'runners', runner.name, 'runs', name, 'folders', 'output'), { recursive: true });
    writeFileSync(path.join(dir, 'runners', runner.name, 'runs', name, 'folders', 'output', 'shut'), 'left', { mode: 0o000 });
    await store.writeRun(runner.name, name, { ...base, name, state, network: { interface: 'br0', mac, ip: '10.0.0.9', ip6: null } });
  };
  await make('ended-alone', 'running', '0a:00:00:00:00:01');
  tasks.set('run-0a0000000001', { status: 'STOPPED', pid: 9, exitStatus: 7, exitedAt: new Date(), waiters: [], opts: { labels: labelsOf('ended-alone') }, signals: [] });
  await make('host-rebooted', 'running', '0a:00:00:00:00:02');
  await make('cut-start', 'starting', '0a:00:00:00:00:03');
  await make('still-on', 'running', '0a:00:00:00:00:04');
  tasks.set('run-0a0000000004', { status: 'RUNNING', pid: 10, exitStatus: null, waiters: [], opts: { labels: labelsOf('still-on') }, signals: [] });

  await startWisp();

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
  const modeLeft = (name) => statSync(path.join(dir, 'runners', runner.name, 'runs', name, 'folders', 'output', 'shut')).mode & 0o7777;
  assert.deepEqual(['ended-alone', 'host-rebooted', 'cut-start', 'still-on'].map(modeLeft), [0o400, 0o400, 0o400, 0]);
  // The run still on is followed again, its name published again, and ends when its task does.
  assert.equal((await recordOf('still-on')).state, 'running');
  assert.ok(published.has(`runner/${runner.name}/still-on`));
  assert.ok(lifecycle.isRunOn(runner.name, 'still-on'));
  exitTask('run-0a0000000004', 0);
  const later = await until('still-on ended', stateIs('still-on', 'ended'));
  assert.equal(later.outcome, 'exited');
});

test('a stop or a kill while a run\'s end is recorded answers RUNNER_RUN_NOT_ON and changes nothing; it ends exited', async () => {
  const name = await lifecycle.createRun(runner, {});
  const running = await until('running', stateIs(name, 'running'));
  const task = taskOf(running);
  const id = task.opts.id;
  usageGate = deferred();
  exitTask(id, 0);
  await until('the end begun', () => usageReads.includes(id));
  await assert.rejects(lifecycle.stopRun(runner.name, name), { code: 'RUNNER_RUN_NOT_ON' });
  await assert.rejects(lifecycle.killRun(runner.name, name), { code: 'RUNNER_RUN_NOT_ON' });
  assert.equal((await recordOf(name)).stopRequestedAt, null);
  usageGate.resolve();
  const ended = await until('ended', stateIs(name, 'ended'));
  assert.equal(ended.outcome, 'exited');
  assert.equal(ended.exitCode, 0);
  assert.equal(ended.stopRequestedAt, null);
  assert.deepEqual(task.signals, []);
});

test('a stop that came after the process ended does not make it stopped, and its timer never signals the next run on the address', async () => {
  const name = await lifecycle.createRun(runner, {});
  const running = await until('running', stateIs(name, 'running'));
  const task = taskOf(running);
  const id = task.opts.id;
  termExits = false;
  // The process exits by itself; Wisp has not seen it yet when the stop comes.
  exitQuietly(id, 0);
  await sleep(5);
  await lifecycle.stopRun(runner.name, name);
  usageGate = deferred();
  tellExit(id);
  await until('the end begun', () => usageReads.includes(id));
  await sleep(1200); // past the grace: the timer the stop armed was cleared when the end began
  assert.deepEqual(task.signals, ['SIGTERM']);
  usageGate.resolve();
  const ended = await until('ended', stateIs(name, 'ended'));
  assert.equal(ended.outcome, 'exited');
  assert.equal(ended.exitCode, 0);

  // The next run takes the same address, and no signal of the ended run reaches it.
  const next = await lifecycle.createRun(runner, {});
  const nextRunning = await until('next running', stateIs(next, 'running'));
  assert.equal(nextRunning.network.mac, running.network.mac);
  await sleep(1200);
  assert.deepEqual(taskOf(nextRunning).signals, []);
  exitTask(taskOf(nextRunning).opts.id, 0);
  await until('next ended', stateIs(next, 'ended'));
});

test('a kill that came after the process ended does not make it killed', async () => {
  const name = await lifecycle.createRun(runner, {});
  const running = await until('running', stateIs(name, 'running'));
  const id = taskOf(running).opts.id;
  exitQuietly(id, 4);
  await sleep(5);
  await lifecycle.killRun(runner.name, name);
  tellExit(id);
  const ended = await until('ended', stateIs(name, 'ended'));
  assert.equal(ended.outcome, 'exited');
  assert.equal(ended.exitCode, 4);
});

test('a stop uses the grace the run started with, not the runner\'s as it is now', async () => {
  const name = await lifecycle.createRun(runner, {});
  const running = await until('running', stateIs(name, 'running'));
  assert.equal(running.stopGraceSeconds, 1);
  await store.updateRunner(runner.name, (r) => ({ ...r, stopGraceSeconds: 60 }));
  termExits = false;
  const askedAt = Date.now();
  await lifecycle.stopRun(runner.name, name);
  const ended = await until('ended', stateIs(name, 'ended'), 4000);
  assert.equal(ended.outcome, 'stopped');
  assert.ok(Date.now() - askedAt < 3000, 'killed after the run\'s own grace of 1 s');
});

test('an address held by a run\'s container whose task runs is passed over, never removed; an ended run\'s leftover is removed and reused', async () => {
  const name = await lifecycle.createRun(runner, {});
  const first = await until('running', stateIs(name, 'running'));
  const id = taskOf(first).opts.id;
  exitTask(id, 0);
  await until('ended', stateIs(name, 'ended'));
  // A run Wisp does not follow (its boot reconcile failed) runs at the first address.
  tasks.set(id, { status: 'RUNNING', pid: 1, exitStatus: null, waiters: [], opts: { labels: labelsOf('unfollowed', 'elsewhere') }, signals: [] });
  const next = await lifecycle.createRun(runner, {});
  const running = await until('running', stateIs(next, 'running'));
  assert.notEqual(running.network.mac, first.network.mac);
  assert.ok(tasks.has(id), 'the running task was left');
  exitTask(taskOf(running).opts.id, 0);
  await until('ended', stateIs(next, 'ended'));

  // Its task has ended and its run (of the runner made here) is recorded ended: a leftover, removed and the address reused.
  tasks.set(id, { status: 'STOPPED', pid: 1, exitStatus: 0, waiters: [], opts: { labels: labelsOf(name) }, signals: [] });
  const third = await lifecycle.createRun(runner, {});
  const reused = await until('running', stateIs(third, 'running'));
  assert.equal(reused.network.mac, first.network.mac);
  exitTask(taskOf(reused).opts.id, 0);
  await until('ended', stateIs(third, 'ended'));

  // A leftover that cannot be removed does not keep the next run from starting.
  leaveTask(id, name, 'STOPPED', { exitStatus: 0 });
  removeFails = true;
  const fourth = await lifecycle.createRun(runner, {});
  const beside = await until('running', stateIs(fourth, 'running'));
  assert.notEqual(beside.network.mac, first.network.mac);
  removeFails = false;
  exitTask(taskOf(beside).opts.id, 0);
  await until('ended', stateIs(fourth, 'ended'));
  tasks.delete(id);
});

test('at Wisp\'s start: a starting run whose own task runs is followed as running, one whose task exited ends exited; one whose address holds another\'s container leaves it; an unreadable record skips only its run; leftovers are swept', async () => {
  await leaveRun('started-on', 'starting', '0b:00:00:00:00:01');
  tasks.set('run-0b0000000001', { status: 'RUNNING', pid: 11, exitStatus: null, waiters: [], opts: { labels: labelsOf('started-on') }, signals: [] });
  await leaveRun('cut-made', 'starting', '0b:00:00:00:00:02');
  tasks.set('run-0b0000000002', { status: 'CREATED', pid: 0, exitStatus: null, waiters: [], opts: { labels: labelsOf('cut-made') }, signals: [] });
  await leaveRun('started-ended', 'starting', '0b:00:00:00:00:08');
  tasks.set('run-0b0000000008', { status: 'STOPPED', pid: 0, exitStatus: 6, exitedAt: new Date(), waiters: [], opts: { labels: labelsOf('started-ended') }, signals: [] });
  await leaveRun('cut-other', 'starting', '0b:00:00:00:00:03');
  tasks.set('run-0b0000000003', { status: 'RUNNING', pid: 12, exitStatus: null, waiters: [], opts: { labels: labelsOf('someone', 'elsewhere') }, signals: [] });
  mkdirSync(path.join(dir, 'runners', runner.name, 'runs', 'broken-one'), { recursive: true });
  writeFileSync(path.join(dir, 'runners', runner.name, 'runs', 'broken-one', 'run.json'), '{ not json');
  await leaveRun('after-broken', 'running', '0b:00:00:00:00:04');
  tasks.set('run-0b0000000004', { status: 'RUNNING', pid: 13, exitStatus: null, waiters: [], opts: { labels: labelsOf('after-broken') }, signals: [] });
  // What ended runs left: a container whose run is recorded ended, one whose task still runs, and a netns alone.
  await leaveRun('long-ended', 'starting', '0b:00:00:00:00:05');
  await store.writeRun(runner.name, 'long-ended', { ...(await recordOf('long-ended')), state: 'ended', outcome: 'exited' });
  tasks.set('run-0b0000000005', { status: 'STOPPED', pid: 0, exitStatus: 0, waiters: [], opts: { labels: labelsOf('long-ended') }, signals: [] });
  tasks.set('run-0b0000000006', { status: 'RUNNING', pid: 14, exitStatus: null, waiters: [], opts: { labels: labelsOf('gone-run', 'gone-runner') }, signals: [] });
  strayNetns.add('run-0b0000000007');

  await startWisp();

  const on = await recordOf('started-on');
  assert.equal(on.state, 'running');
  assert.equal(on.network.ip, '10.0.0.5');
  assert.equal(on.mdnsHostname, `${runner.name}-started-on.local`);
  assert.ok(lifecycle.isRunOn(runner.name, 'started-on'));
  const cut = await until('cut', stateIs('cut-made', 'ended'));
  assert.equal(cut.outcome, 'interrupted');
  assert.equal(tasks.has('run-0b0000000002'), false, 'what the cut start made is removed');
  const startedEnded = await until('started-ended', stateIs('started-ended', 'ended'));
  assert.equal(startedEnded.outcome, 'exited', 'a start that got its task going, then exited while Wisp was down, ends with its code');
  assert.equal(startedEnded.exitCode, 6);
  const other = await until('cut-other', stateIs('cut-other', 'ended'));
  assert.equal(other.outcome, 'interrupted');
  assert.ok(tasks.has('run-0b0000000003'), 'another run\'s container is left');
  assert.ok(lifecycle.isRunOn(runner.name, 'after-broken'), 'a run after an unreadable record is still followed');
  assert.equal(tasks.has('run-0b0000000005'), false, 'an ended run\'s leftover is swept');
  assert.ok(tasks.has('run-0b0000000006'), 'a container whose task runs is never swept');
  assert.equal(strayNetns.has('run-0b0000000007'), false, 'a netns nothing holds is swept');

  for (const id of ['run-0b0000000001', 'run-0b0000000004']) exitTask(id, 0);
  await until('both ended', async () => (await recordOf('started-on')).state === 'ended' && (await recordOf('after-broken')).state === 'ended');
  tasks.delete('run-0b0000000003');
  tasks.delete('run-0b0000000006');
});

test('with containerd down at Wisp\'s start: a running run is followed all the same, its name published, and ends with its code once containerd answers', async () => {
  await leaveRun('still-on', 'running', '0c:00:00:00:00:01', { network: { interface: 'br0', mac: '0c:00:00:00:00:01', ip: '10.0.0.9', ip6: null } });
  leaveTask('run-0c0000000001', 'still-on', 'RUNNING');
  containerdDown = true;
  await takeUpRuns();
  assert.ok(lifecycle.isRunOn(runner.name, 'still-on'));
  assert.ok(published.has(`runner/${runner.name}/still-on`));
  await sleep(20);
  assert.equal((await recordOf('still-on')).state, 'running');
  containerdDown = false; // and nothing else is done for it: no settle
  exitTask('run-0c0000000001', 5);
  const ended = await until('ended', stateIs('still-on', 'ended'));
  assert.deepEqual([ended.outcome, ended.exitCode], ['exited', 5]);
});

test('with containerd down at Wisp\'s start: a running run takes a stop once containerd answers', async () => {
  await leaveRun('still-on', 'running', '0c:00:00:00:00:02');
  leaveTask('run-0c0000000002', 'still-on', 'RUNNING');
  containerdDown = true;
  await takeUpRuns();
  containerdDown = false;
  await lifecycle.stopRun(runner.name, 'still-on');
  assert.equal((await until('ended', stateIs('still-on', 'ended'))).outcome, 'stopped');
});

test('with containerd down at Wisp\'s start: a cut start is on until containerd answers, then followed when its process runs, interrupted when it never did', async () => {
  await leaveRun('got-far', 'starting', '0c:00:00:00:00:03');
  leaveTask('run-0c0000000003', 'got-far', 'RUNNING');
  await leaveRun('cut-made', 'starting', '0c:00:00:00:00:04');
  leaveTask('run-0c0000000004', 'cut-made', 'CREATED');
  containerdDown = true;
  await takeUpRuns();
  assert.deepEqual(['got-far', 'cut-made'].map((run) => lifecycle.isRunOn(runner.name, run)), [true, true]);
  assert.deepEqual([(await recordOf('got-far')).state, (await recordOf('cut-made')).state], ['starting', 'starting']);
  containerdDown = false; // and nothing else is done for them
  await until('got-far running', stateIs('got-far', 'running'));
  assert.equal((await until('cut-made ended', stateIs('cut-made', 'ended'))).outcome, 'interrupted');
  assert.equal(tasks.has('run-0c0000000004'), false);
  exitTask('run-0c0000000003', 0);
  assert.equal((await until('ended', stateIs('got-far', 'ended'))).outcome, 'exited');
});

test('a cut start asked to end before containerd said how far it got ends as asked: signalled when its process runs', async () => {
  for (const [run, mac] of [['stop-on', '0c:00:00:00:00:05'], ['kill-on', '0c:00:00:00:00:06'], ['stop-off', '0c:00:00:00:00:07']]) {
    await leaveRun(run, 'starting', mac);
  }
  leaveTask('run-0c0000000005', 'stop-on', 'RUNNING');
  leaveTask('run-0c0000000006', 'kill-on', 'RUNNING');
  const signals = ['run-0c0000000005', 'run-0c0000000006'].map((id) => tasks.get(id).signals);
  containerdDown = true;
  await takeUpRuns();
  containerdDown = false;
  await lifecycle.stopRun(runner.name, 'stop-on');
  await lifecycle.killRun(runner.name, 'kill-on');
  await lifecycle.stopRun(runner.name, 'stop-off');
  const outcomes = [];
  for (const run of ['stop-on', 'kill-on', 'stop-off']) outcomes.push((await until(run, stateIs(run, 'ended'))).outcome);
  assert.deepEqual(outcomes, ['stopped', 'killed', 'stopped']);
  assert.deepEqual(signals, [['SIGTERM'], ['SIGKILL']]);
});

test('the late sweep leaves a run started since alone: one running, one still starting', async () => {
  await takeUpRuns();
  const on = await lifecycle.createRun(runner, {});
  const running = await until('running', stateIs(on, 'running'));
  publishGate = { reached: deferred(), open: deferred() };
  const starting = await lifecycle.createRun(runner, {});
  await publishGate.reached.promise; // its task runs, its record still says starting
  removed.length = 0;
  await sweepRuns();
  assert.deepEqual(removed, []);
  assert.equal((await recordOf(on)).state, 'running');
  assert.equal((await recordOf(starting)).state, 'starting');
  assert.ok(taskOf(running));
  assert.ok(published.has(`runner/${runner.name}/${on}`));
  publishGate.open.resolve();
  const second = await until('running', stateIs(starting, 'running'));
  for (const record of [running, second]) exitTask(taskOf(record).opts.id, 0);
  await until('both ended', async () => await stateIs(on, 'ended')() && await stateIs(starting, 'ended')());
});

test('a run started beside the late sweep gets neither an address the sweep is at nor its own swept, though a leftover was listed there', async () => {
  const { poolMac, taskIdForMac } = await import('./macPool.js');
  const [first, second] = [0, 1].map((i) => poolMac('0123456789abcdef0123456789abcdef', i));
  await leaveRun('ended-long', 'ended', first);
  for (const mac of [first, second]) leaveTask(taskIdForMac(mac), 'ended-long', 'STOPPED');
  const gate = { reached: deferred(), open: deferred() };
  removeGate = gate;
  removed.length = 0;
  const swept = sweepRuns();
  assert.equal(await gate.reached.promise, taskIdForMac(first));
  removeGate = null;
  startGate = deferred();
  const since = await lifecycle.createRun(runner, {});
  // It has removed the leftover at the second address, and its own task is not made yet.
  await until('its address', async () => (await recordOf(since)).network.mac === second && !tasks.has(taskIdForMac(second)));
  gate.open.resolve();
  await swept;
  assert.deepEqual(removed, [taskIdForMac(second), taskIdForMac(first)]);
  startGate.resolve();
  const running = await until('running', stateIs(since, 'running'));
  exitTask(taskOf(running).opts.id, 0);
  await until('ended', stateIs(since, 'ended'));
});

// Last: Wisp's stop is for good in this process.
test('once Wisp is stopping a start, a stop and a kill answer SHUTTING_DOWN; a launch it cut stays starting for the next start of Wisp', async () => {
  const on = await lifecycle.createRun(runner, {});
  await until('running', stateIs(on, 'running'));
  startGate = deferred();
  const cut = await lifecycle.createRun(runner, {});
  await sleep(20);
  lifecycle.detachRuns();
  startGate.resolve();
  await sleep(50);
  assert.equal((await recordOf(cut)).state, 'starting');
  assert.equal((await recordOf(cut)).error, null);
  await assert.rejects(lifecycle.createRun(runner, {}), { code: 'SHUTTING_DOWN' });
  await assert.rejects(lifecycle.stopRun(runner.name, on), { code: 'SHUTTING_DOWN' });
  await assert.rejects(lifecycle.killRun(runner.name, on), { code: 'SHUTTING_DOWN' });
  assert.equal((await recordOf(on)).state, 'running');
});
