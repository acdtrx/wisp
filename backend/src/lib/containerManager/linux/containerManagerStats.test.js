/*
 * A container's figures by its state, with containerd faked: the modules around the
 * stats read are mocked (node --test --experimental-test-module-mocks).
 */
import { beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';

/** The faked containerd: the one task, its metrics, and the process's uptime from /proc. */
const containerd = { task: null, metrics: null, procUptime: null, metricsCalls: 0 };
const containerState = { containerStartTimes: new Map() };

const url = (path) => new URL(path, import.meta.url).href;
mock.module(url('./containerManagerConnection.js'), {
  exports: {
    containerState,
    getClient: () => ({}),
    callUnary: async () => {
      containerd.metricsCalls += 1;
      return { metrics: containerd.metrics ? [{ data: containerd.metrics }] : [] };
    },
    unpackAny: (data) => data,
  },
});
mock.module(url('./containerManagerLifecycle.js'), {
  exports: {
    getTaskState: async () => containerd.task,
  },
});
mock.module(url('./procUptime.js'), { exports: { processUptimeMsFromProc: async () => containerd.procUptime } });

const { forgetContainerStats, getContainerStats } = await import('./containerManagerStats.js');

beforeEach(() => {
  Object.assign(containerd, { task: null, metrics: null, procUptime: null, metricsCalls: 0 });
  containerState.containerStartTimes.clear();
  mock.timers.reset();
});

test('a container without a task, or whose process has ended, has no figures and no pid: null, never zero', async () => {
  for (const task of [null, { status: 'STOPPED', pid: 4242 }]) {
    containerd.task = task;
    assert.deepEqual(await getContainerStats('c'), {
      state: 'stopped', cpuPercent: null, memoryUsageMiB: null, uptime: null, pid: null,
    });
  }
  assert.equal(containerd.metricsCalls, 0);
});

test('a paused container keeps its pid and has no figures', async () => {
  containerd.task = { status: 'PAUSED', pid: 4242 };
  containerd.metrics = { cpu: { usageUsec: 5_000_000 }, memory: { usage: 64 * 1024 * 1024 } };
  assert.deepEqual(await getContainerStats('c'), {
    state: 'paused', cpuPercent: null, memoryUsageMiB: null, uptime: null, pid: 4242,
  });
  assert.equal(containerd.metricsCalls, 0);
});

test('a running container has its figures, its CPU from the second sample on', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  containerd.task = { status: 'RUNNING', pid: 4242 };
  containerd.metrics = { cpu: { usageUsec: 5_000_000 }, memory: { usage: 64 * 1024 * 1024 } };
  containerd.procUptime = 90_000;
  assert.deepEqual(await getContainerStats('c'), {
    state: 'running', cpuPercent: null, memoryUsageMiB: 64, uptime: 90_000, pid: 4242,
  });
  mock.timers.tick(2_000);
  containerd.metrics = { cpu: { usageUsec: 5_250_000 }, memory: { usage: 64 * 1024 * 1024 } };
  assert.equal((await getContainerStats('c')).cpuPercent, 12.5);
  mock.timers.tick(2_000);
  assert.equal((await getContainerStats('c')).cpuPercent, 0, 'an idle container is a real 0');
});

test('the first CPU figure after a pause in watching is null, and the next is since it', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  containerd.task = { status: 'RUNNING', pid: 4242 };
  containerd.metrics = { cpu: { usageUsec: 5_000_000 } };
  await getContainerStats('c-pause');
  mock.timers.tick(3_600_000);
  assert.equal((await getContainerStats('c-pause')).cpuPercent, null);
  mock.timers.tick(2_000);
  containerd.metrics = { cpu: { usageUsec: 5_250_000 } };
  assert.equal((await getContainerStats('c-pause')).cpuPercent, 12.5);
});

test('a running container whose start time is not known has no uptime', async () => {
  containerd.task = { status: 'RUNNING', pid: 4242 };
  assert.equal((await getContainerStats('c')).uptime, null);
  containerState.containerStartTimes.set('c', Date.now() - 5_000);
  const { uptime } = await getContainerStats('c');
  assert.ok(uptime >= 5_000 && uptime < 10_000, `uptime ${uptime}`);
});

test('a task on the same id with another process is a first sample: never against the old one', async () => {
  containerd.task = { status: 'RUNNING', pid: 4242 };
  containerd.metrics = { cpu: { usageUsec: 90_000_000 }, memory: { usage: 0 } };
  await getContainerStats('run-a');
  await new Promise((r) => setTimeout(r, 5));
  // The next run on this id: a new process whose CPU time starts again near zero.
  containerd.task = { status: 'RUNNING', pid: 5151 };
  containerd.metrics = { cpu: { usageUsec: 1_000 }, memory: { usage: 0 } };
  assert.equal((await getContainerStats('run-a')).cpuPercent, null);
});

test('a forgotten task starts with a first sample', async () => {
  containerd.task = { status: 'RUNNING', pid: 4242 };
  containerd.metrics = { cpu: { usageUsec: 90_000_000 }, memory: { usage: 0 } };
  await getContainerStats('run-b');
  forgetContainerStats('run-b');
  await new Promise((r) => setTimeout(r, 5));
  containerd.metrics = { cpu: { usageUsec: 1_000 }, memory: { usage: 0 } };
  assert.equal((await getContainerStats('run-b')).cpuPercent, null);
});

test('a CPU figure is never below 0, even when the counter went back', async () => {
  containerd.task = { status: 'RUNNING', pid: 4242 };
  containerd.metrics = { cpu: { usageUsec: 90_000_000 }, memory: { usage: 0 } };
  await getContainerStats('c-back');
  await new Promise((r) => setTimeout(r, 5));
  containerd.metrics = { cpu: { usageUsec: 1_000 }, memory: { usage: 0 } };
  assert.equal((await getContainerStats('c-back')).cpuPercent, 0);
});
