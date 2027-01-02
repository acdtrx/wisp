/*
 * A runner whose runner.json cannot be read, and a run whose run.json cannot
 * (docs/specs/RUNNERS.md, The runner): what reads, commands and Wisp's own passes do of
 * them, on real records in a temporary root, with a fake containerd (node --test
 * --experimental-test-module-mocks).
 */
import { after, before, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { followLogFile } from '../containerManager/index.js';

const root = mkdtempSync(path.join(tmpdir(), 'wisp-broken-runner-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

/** id → { status, labels, told } : the tasks containerd holds; `told()` once it ended. */
const tasks = new Map();
/** When set, a kill leaves the process on. */
let killFails = false;
/** When set, containerd answers nothing. */
let containerdDown = false;
/** A path the system refuses to remove: what is beside it in the same removal goes, as with the real `rm`. */
let unremovable = null;
const pulled = [];

function end(id) {
  const task = tasks.get(id);
  task.status = 'STOPPED';
  task.told.resolve();
}
function addTask(id, labels, status = 'RUNNING') {
  tasks.set(id, { status, labels, told: Promise.withResolvers() });
}

mock.module('node:fs/promises', {
  exports: {
    ...fsPromises,
    rm: async (target, options) => {
      if (unremovable !== target && !unremovable?.startsWith(`${target}/`)) return fsPromises.rm(target, options);
      for (const entry of unremovable === target ? [] : await fsPromises.readdir(target)) {
        const inside = path.join(target, entry);
        if (inside !== unremovable && !unremovable.startsWith(`${inside}/`)) await fsPromises.rm(inside, options);
      }
      throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    },
  },
});
const url = (file) => new URL(file, import.meta.url).href;
mock.module(url('../containerManager/index.js'), {
  exports: {
    assertContainerdConnected() {
      if (containerdDown) throw Object.assign(new Error('containerd is not reachable'), { code: 'NO_CONTAINERD' });
    },
    applyEnvPatch: () => false,
    validateEnvPatch() {},
    ensureImage: async (ref) => ref,
    getImageDigest: async () => 'sha256:abc',
    isLocalImageRef: () => false,
    pullImage: async (ref) => { pulled.push(ref); },
    resolveContainerImageRef: async (ref) => ({ ref }),
    readLogFileTail: async () => ({ lines: [] }),
    readLogFileHistory: async () => ({ lines: [], offset: 0 }),
    followLogFile,
    logFileReadStream: () => null,
    readOneOffTaskStats: async () => ({ cpuPercent: 1, memoryUsageMiB: 2, uptime: 3 }),
    readOneOffTaskUsage: async () => null,
    startOneOffTask: async ({ id, labels }) => {
      addTask(id, labels);
      return { pid: 1, ip: '10.0.0.5/24' };
    },
    getOneOffTaskLabels: async (id) => tasks.get(id)?.labels ?? null,
    getOneOffTask: async (id) => {
      const task = tasks.get(id);
      return task ? { status: task.status, pid: 1, exitStatus: task.status === 'STOPPED' ? 0 : null, exitedAt: null } : null;
    },
    waitForOneOffTask: async (id, { signal }) => {
      const cut = Promise.withResolvers();
      signal.addEventListener('abort', () => cut.reject(signal.reason), { once: true });
      await Promise.race([tasks.get(id).told.promise, cut.promise]);
    },
    signalOneOffTask: async (id) => { if (!killFails) end(id); },
    // As the real one: a process its kill left on keeps all it has in containerd.
    removeOneOffTask: async (id) => {
      if (killFails && tasks.get(id)?.status === 'RUNNING') throw new Error(`One-off task ${id} is still on after it was killed`);
      tasks.delete(id);
    },
    listOneOffTasks: async () => [...tasks].map(([id, { labels }]) => ({ id, labels })),
    listStrayOneOffNetns: async () => [],
  },
});
mock.module(url('../networking/index.js'), {
  exports: {
    getDefaultBridge: async () => 'br0',
    ipv4CidrFromProcFibTrie: async () => '10.0.0.5/24',
    ipv6GlobalCidrFromProcIfInet6: async () => null,
  },
});
mock.module(url('../mdns/index.js'), {
  exports: {
    registerAddress: async () => {}, deregisterAddress: async () => {}, sanitizeHostname: (s) => s, stripCidr: (s) => String(s ?? '').split('/')[0],
  },
});
mock.module(url('../workloadFollowUps.js'), { exports: { followRunnerDelete: async () => {} } });

const { setLog } = await import('../log.js');
/** What Wisp logged: each line's fields and text, as one string. */
const lines = [];
const note = (fields, text) => lines.push(`${JSON.stringify(fields)} ${text}`);
const logger = { debug() {}, info() {}, warn: note, error: note, child: () => logger };
setLog(logger);
after(() => setLog(null));

const { errorAnswer } = await import('../appErrors.js');
const { listJobs, whenJobEnds } = await import('../jobs/index.js');
const {
  editRunner, startRunnerCreateJob, startRunnerDeleteJob, startRunnerImageUpdateJob, startRunnerRun, stopRunnerRun,
} = await import('../runnerOperations.js');
const { setMachineIdPath } = await import('./macPool.js');
const { detachRuns, isRunOn } = await import('./runLifecycle.js');
const { followRunLog } = await import('./runnerLogs.js');
const { openRunFile } = await import('./runOutput.js');
const { takeUpRunsAtBoot } = await import('./runnerBoot.js');
const { getRunDetail, getRunnerDetail, listRunners, listRunnersForOverview, listRunnersOnBridge, assertNoRunnerUsesImage } = await import('./runnerViews.js');
const { readRun, runLogPath, setRunnersRoot, writeRun, writeRunner } = await import('./runnerStore.js');
const { sampleRunStats } = await import('./runStats.js');

const runners = path.join(root, 'runners');
const runnerJson = (name) => path.join(runners, name, 'runner.json');
const runJson = (runner, run) => path.join(runners, runner, 'runs', run, 'run.json');
/** A record cut by hand: the parser's own text would quote the secret beside the break. */
const DAMAGED = '{"env":{"TOKEN":{"value":"hunter2",,}}}';
const ENDED = {
  label: null, state: 'ended', outcome: 'exited', exitCode: 0, startedAt: '2026-12-21T10:00:00.000Z', endedAt: '2026-12-21T10:01:00.000Z',
  stopGraceSeconds: 1, folders: [{ name: 'output', containerPath: '/output', keep: true }], network: { interface: 'br0', mac: null, ip: null, ip6: null },
};

async function create(name, fields = {}) {
  mkdirSync(path.join(runners, name, 'runs'), { recursive: true });
  await writeRunner(name, {
    name, image: 'localhost/app:1', env: {}, folders: [], network: { interface: 'br0' }, stopGraceSeconds: 1, keepRuns: 20, createdAt: '2026-12-01T10:00:00.000Z', ...fields,
  });
}
async function addRun(runner, name, fields = {}) {
  mkdirSync(path.join(runners, runner, 'runs', name, 'folders', 'output'), { recursive: true });
  writeFileSync(path.join(runners, runner, 'runs', name, 'folders', 'output', 'a'), 'hello');
  await writeRun(runner, name, { ...ENDED, name, ...fields });
}
const breakRunner = (name) => writeFileSync(runnerJson(name), DAMAGED);
const reasonOf = (name) => `The record of runner "${name}" is not valid JSON: line 1 column 36`;
const byName = (list) => Object.fromEntries(list.map((r) => [r.name, r]));
/** What a request that fails so answers: its status, code and detail. */
const refusal = async (promise) => {
  const { status, body } = errorAnswer(await promise.then(() => assert.fail('not refused'), (err) => err));
  return [status, body.error, body.detail];
};
async function until(what, predicate) {
  for (let i = 0; i < 400; i += 1) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out waiting for ${what}`);
}
async function runIsOn(runner) {
  const { name } = await startRunnerRun({ name: runner });
  await until('the run to be running', async () => (await readRun(runner, name)).state === 'running');
  return name;
}
async function deleteRunner(name) {
  const { jobId } = await startRunnerDeleteJob({ name, log: logger });
  await whenJobEnds(jobId);
  return listJobs().find((j) => j.jobId === jobId).status;
}

before(() => {
  writeFileSync(path.join(root, 'machine-id'), '0123456789abcdef0123456789abcdef\n');
  setMachineIdPath(path.join(root, 'machine-id'));
  setRunnersRoot(runners);
});
after(() => detachRuns());

beforeEach(() => {
  rmSync(runners, { recursive: true, force: true });
  mkdirSync(runners);
  tasks.clear();
  killFails = false;
  containerdDown = false;
  unremovable = null;
  lines.length = 0;
});

test('a runner whose record cannot be read is listed as broken with the reason, in the list and the overview; every other is as it is', async () => {
  for (const name of ['a', 'b', 'c']) await create(name);
  await addRun('a', 'brave-otter');
  const [list, overview] = [byName(await listRunners()), byName(await listRunnersForOverview())];
  breakRunner('b');
  rmSync(runnerJson('c'));
  mkdirSync(runnerJson('c'));
  const closed = 'Cannot read the record of runner "c": illegal operation on a directory (EISDIR)';
  assert.deepEqual(byName(await listRunners()), {
    a: list.a,
    b: { name: 'b', type: 'runner', state: 'broken', error: reasonOf('b') },
    c: { name: 'c', type: 'runner', state: 'broken', error: closed },
  });
  assert.deepEqual(byName(await listRunnersForOverview()), {
    a: overview.a,
    b: { name: 'b', state: 'broken', error: reasonOf('b') },
    c: { name: 'c', state: 'broken', error: closed },
  });
});

test('a runner whose record is closed to Wisp says so; a folder with no record is no runner', { skip: process.getuid() === 0 && 'root reads it' }, async (t) => {
  await create('closed');
  await create('shut');
  mkdirSync(path.join(runners, 'empty'));
  chmodSync(runnerJson('closed'), 0);
  chmodSync(path.join(runners, 'shut'), 0);
  t.after(() => { if (existsSync(path.join(runners, 'shut'))) chmodSync(path.join(runners, 'shut'), 0o700); });
  assert.deepEqual((await listRunners()).map((r) => r.error), ['closed', 'shut'].map((name) => `Cannot read the record of runner "${name}": permission denied (EACCES)`));
  assert.equal((await refusal(getRunnerDetail('closed')))[0], 500);
  assert.equal(await deleteRunner('shut'), 'done');
  assert.equal(existsSync(path.join(runners, 'shut')), false);
});

test('a broken runner\'s detail, edit, image update and start answer why its record cannot be read, and start nothing', async () => {
  await create('b');
  breakRunner('b');
  const answer = [422, 'PARSE_ERROR', reasonOf('b')];
  assert.deepEqual(await refusal(getRunnerDetail('b')), answer);
  assert.deepEqual(await refusal(editRunner({ name: 'b', changes: { keepRuns: 3 } })), answer);
  assert.deepEqual(await refusal(startRunnerImageUpdateJob({ name: 'b', log: logger })), answer);
  assert.deepEqual(await refusal(startRunnerRun({ name: 'b' })), answer);
  assert.equal(pulled.length + tasks.size, 0);
});

test('the runs of a broken runner are read, stopped and fetched as any other\'s, and one that is on goes to its end', async () => {
  await create('b');
  await addRun('b', 'brave-otter');
  const [on, other] = [await runIsOn('b'), await runIsOn('b')];
  breakRunner('b');
  assert.equal((await getRunDetail('b', 'brave-otter')).outcome, 'exited');
  const { stream } = await openRunFile('b', 'brave-otter', 'output', 'a');
  assert.equal((await stream.toArray()).join(''), 'hello');
  assert.equal((await sampleRunStats('b', on)).cpuPercent, 1);
  end(`run-${(await readRun('b', on)).network.mac.replaceAll(':', '')}`);
  await until('its end', () => !isRunOn('b', on));
  assert.equal((await getRunDetail('b', on)).outcome, 'exited');
  await stopRunnerRun({ name: 'b', run: other });
  await until('its stop', () => !isRunOn('b', other));
  assert.equal((await getRunDetail('b', other)).outcome, 'stopped');
});

test('the delete of a broken runner ends its runs and removes everything of it, a run whose record is broken and that Wisp does not follow too', async () => {
  await create('b');
  await create('a');
  await runIsOn('b');
  const kept = await runIsOn('a');
  // On when Wisp started, its record broken by then.
  await addRun('b', 'calm-heron');
  writeFileSync(runJson('b', 'calm-heron'), DAMAGED);
  addTask('run-0b0000000001', { 'wisp.runner': 'b', 'wisp.run': 'calm-heron' });
  await takeUpRunsAtBoot();
  breakRunner('b');
  assert.equal(await deleteRunner('b'), 'done');
  assert.equal(existsSync(path.join(runners, 'b')), false);
  assert.deepEqual([...tasks.values()].map((t) => t.labels['wisp.runner']), ['a']);
  assert.deepEqual((await listRunners()).map((r) => [r.name, r.runsOn]), [['a', 1]]);
  assert.ok(isRunOn('a', kept));
});

test('a delete whose run is still on after its kill fails, and the runner is still there to delete', async () => {
  await create('b');
  breakRunner('b');
  addTask('run-0b0000000001', { 'wisp.runner': 'b', 'wisp.run': 'calm-heron' });
  killFails = true;
  for (let i = 0; i < 2; i += 1) {
    assert.equal(await deleteRunner('b'), 'error');
    assert.equal((await listRunners())[0].state, 'broken');
    assert.ok(existsSync(path.join(runners, 'b', 'runs')));
  }
  killFails = false;
  assert.equal(await deleteRunner('b'), 'done');
});

test('a delete does not wait without end for a run Wisp follows that its kill leaves on: it fails, and a second one finds the run again', async (t) => {
  await create('b');
  const run = await runIsOn('b');
  writeFileSync(runJson('b', run), DAMAGED);
  killFails = true;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const deleting = deleteRunner('b');
  let status = null;
  deleting.then((s) => { status = s; });
  for (let i = 0; i < 50 && !status; i += 1) {
    await new Promise(setImmediate);
    t.mock.timers.tick(10_000);
  }
  assert.equal(status, 'error');
  t.mock.timers.reset();
  assert.ok(existsSync(runnerJson('b')));
  killFails = false;
  assert.equal(await deleteRunner('b'), 'done');
  assert.deepEqual([tasks.size, isRunOn('b', run)], [0, false]);
});

test('a start that Wisp\'s restart cut is no longer followed once its record cannot be read, said once, and the runner\'s delete ends it', async () => {
  const id = 'run-0b0000000001';
  await create('b');
  await addRun('b', 'calm-heron', {
    state: 'starting', outcome: null, endedAt: null, network: { interface: 'br0', mac: '0b:00:00:00:00:01', ip: null, ip6: null },
  });
  containerdDown = true;
  await takeUpRunsAtBoot();
  assert.ok(isRunOn('b', 'calm-heron'));
  writeFileSync(runJson('b', 'calm-heron'), DAMAGED);
  addTask(id, { 'wisp.runner': 'b', 'wisp.run': 'calm-heron' });
  containerdDown = false;
  lines.length = 0;
  await until('Wisp to let go of it', () => !isRunOn('b', 'calm-heron'));
  assert.equal(tasks.get(id).status, 'RUNNING');
  await new Promise((resolve) => setTimeout(resolve, 1200)); // past the next time it would be asked about
  assert.equal(lines.filter((l) => l.includes('calm-heron')).length, 1);
  assert.equal(await deleteRunner('b'), 'done');
  assert.deepEqual([tasks.size, existsSync(path.join(runners, 'b'))], [0, false]);
});

test('a runner whose runs cannot be listed is broken the same way, and the others are as they are', async () => {
  await create('a');
  await create('b');
  rmSync(path.join(runners, 'b', 'runs'), { recursive: true });
  writeFileSync(path.join(runners, 'b', 'runs'), '');
  const reason = 'Cannot read the runs of runner "b": not a directory (ENOTDIR)';
  const broken = { name: 'b', state: 'broken', error: reason };
  assert.deepEqual((await listRunners()).map((r) => r.error ?? r.runsOn), [0, reason]);
  assert.deepEqual((await listRunnersForOverview())[1], broken);
  const answer = [500, 'INTERNAL_ERROR', reason];
  assert.deepEqual(await refusal(getRunnerDetail('b')), answer);
  assert.deepEqual(await refusal(editRunner({ name: 'b', changes: { keepRuns: 3 } })), answer);
  assert.deepEqual(await refusal(startRunnerRun({ name: 'b' })), answer);
  assert.deepEqual(await refusal(listRunnersOnBridge('br0')), answer);
  assert.equal(lines.filter((l) => l.includes(JSON.stringify(reason))).length, 1);
  assert.equal(await deleteRunner('b'), 'done');
});

test('a delete that could not remove all of it leaves the runner listed, broken or not, to delete again', async () => {
  for (const broken of [false, true]) {
    await create('b');
    await addRun('b', 'brave-otter');
    if (broken) breakRunner('b');
    unremovable = path.join(runners, 'b', 'runs', 'brave-otter', 'folders');
    assert.equal(await deleteRunner('b'), 'error');
    assert.deepEqual((await listRunners()).map((r) => [r.name, r.state]), [['b', broken ? 'broken' : undefined]]);
    unremovable = null;
    assert.equal(await deleteRunner('b'), 'done');
    assert.equal(existsSync(path.join(runners, 'b')), false);
  }
});

test('a create under a broken runner\'s name is refused, and says to delete it first', async () => {
  await create('b');
  const body = { name: 'b', image: 'localhost/app:1' };
  assert.deepEqual(await refusal(startRunnerCreateJob({ body, log: logger })), [409, 'RUNNER_EXISTS', 'A runner "b" exists']);
  breakRunner('b');
  assert.deepEqual(await refusal(startRunnerCreateJob({ body, log: logger })), [
    409, 'RUNNER_EXISTS', 'Runner "b" exists and its record cannot be read: delete it first, or pick another name',
  ]);
});

test('what uses an image or a bridge cannot be told while one runner is broken, and the refusal names it', async () => {
  await create('a');
  await create('b', { network: { interface: 'br0-vlan20' } });
  assert.deepEqual(await listRunnersOnBridge('br0-vlan20'), ['b']);
  breakRunner('b');
  assert.deepEqual(await refusal(listRunnersOnBridge('br0-vlan20')), [422, 'PARSE_ERROR', reasonOf('b')]);
  assert.deepEqual(await refusal(assertNoRunnerUsesImage('localhost/other:1')), [
    422, 'PARSE_ERROR', `Cannot tell whether image "localhost/other:1" is in use: ${reasonOf('b')}`,
  ]);
});

test('a record repaired by hand makes it a runner again at the next read', async () => {
  await create('b');
  const [whole] = await listRunners();
  breakRunner('b');
  assert.equal((await listRunners())[0].state, 'broken');
  await create('b');
  assert.deepEqual(await listRunners(), [whole]);
});

test('a run whose record cannot be read is in no list, and its own routes answer why', async () => {
  await create('a');
  await addRun('a', 'brave-otter', { state: 'running', outcome: null });
  await addRun('a', 'calm-heron', { startedAt: '2026-12-22T10:00:00.000Z' });
  writeFileSync(runJson('a', 'calm-heron'), DAMAGED);
  const [listed] = await listRunners();
  assert.deepEqual([listed.runsOn, listed.lastRun.name], [1, 'brave-otter']);
  assert.deepEqual((await listRunnersForOverview())[0].runsOn.map((r) => r.name), ['brave-otter']);
  assert.deepEqual((await getRunnerDetail('a')).runs.map((r) => r.name), ['brave-otter']);
  const answer = [422, 'PARSE_ERROR', 'The record of run "calm-heron" of "a" is not valid JSON: line 1 column 36'];
  for (const ask of [getRunDetail, sampleRunStats, (name, run) => stopRunnerRun({ name, run }), (name, run) => openRunFile(name, run, 'output', 'a')]) {
    assert.deepEqual(await refusal(ask('a', 'calm-heron')), answer);
  }
});

test('a log that is followed when its run\'s record breaks ends with the reason, once what the log holds is out', async () => {
  await create('a');
  await addRun('a', 'calm-heron', { state: 'running', outcome: null });
  writeFileSync(runLogPath('a', 'calm-heron'), 'one\n');
  const seen = [];
  const ended = new Promise((resolve) => {
    followRunLog('a', 'calm-heron', 0, {
      onLine: (line) => { seen.push(line); writeFileSync(runJson('a', 'calm-heron'), DAMAGED); },
      onEnd: () => resolve('ended'),
      onBroken: (err) => resolve(err.code),
    });
  });
  assert.equal(await ended, 'PARSE_ERROR');
  assert.deepEqual(seen, ['one']);
});

test('a broken record is logged once while it lasts, and again once it broke anew; no line holds a word of it', async () => {
  await create('told');
  await create('b');
  await addRun('told', 'calm-heron');
  const readAll = async () => {
    for (let i = 0; i < 2; i += 1) {
      await listRunners();
      await listRunnersForOverview();
      await getRunnerDetail('told');
      await listRunnersOnBridge('br0').catch(() => { /* refused while one is broken */ });
    }
  };
  const logged = () => [lines.filter((l) => l.includes('"runner":"b"')).length, lines.filter((l) => l.includes('calm-heron')).length];
  breakRunner('b');
  writeFileSync(runJson('told', 'calm-heron'), DAMAGED);
  await readAll();
  assert.deepEqual(logged(), [1, 1]);
  assert.ok(lines.some((l) => l.includes(JSON.stringify(reasonOf('b')))));
  await create('b');
  await addRun('told', 'calm-heron');
  await readAll();
  assert.deepEqual(logged(), [1, 1]);
  breakRunner('b');
  writeFileSync(runJson('told', 'calm-heron'), DAMAGED);
  await readAll();
  await takeUpRunsAtBoot();
  assert.equal(logged()[0], 2);
  assert.doesNotMatch(lines.join('\n'), /hunter2|TOKEN/);
});
