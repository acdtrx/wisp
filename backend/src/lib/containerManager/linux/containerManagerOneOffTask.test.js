/*
 * A one-off task's OCI spec: a container's, with no swap, limit or none.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildOneOffTaskSpec } from './containerManagerOneOffTask.js';
import { buildOCISpec } from './containerManagerSpec.js';

const MiB = 1024 * 1024;

function taskOpts(memoryLimitMiB) {
  return {
    id: 'run-abc',
    command: ['/bin/sh', '-c', 'true'],
    env: { A: '1' },
    hostname: 'brave-otter',
    cpuLimit: null,
    memoryLimitMiB,
    binds: [{ name: 'out', source: '/var/lib/wisp/runners/r/runs/brave-otter/folders/out', containerPath: '/out' }],
  };
}

test('a task with a memory limit has it on RAM, and no swap', () => {
  const spec = buildOneOffTaskSpec(taskOpts(64), {}, '/etc/resolv.conf');
  assert.deepEqual(spec.linux.resources, {
    memory: { limit: 64 * MiB },
    unified: { 'memory.swap.max': '0' },
  });
});

test('a task with no memory limit has no swap either', () => {
  const spec = buildOneOffTaskSpec(taskOpts(null), {}, '/etc/resolv.conf');
  assert.deepEqual(spec.linux.resources, { unified: { 'memory.swap.max': '0' } });
});

test("past its swap, a task's spec is the container spec of the same settings", () => {
  const opts = taskOpts(64);
  const task = buildOneOffTaskSpec(opts, {}, '/etc/resolv.conf');
  const container = buildOCISpec({
    name: opts.id,
    command: opts.command,
    env: { A: { value: '1' } },
    cpuLimit: null,
    memoryLimitMiB: 64,
    mounts: [{ name: 'out', type: 'directory', containerPath: '/out' }],
  }, {}, '', {
    resolvConfPath: '/etc/resolv.conf',
    hostname: opts.hostname,
    mountSources: new Map([['out', opts.binds[0].source]]),
  });
  delete task.linux.resources.unified;
  assert.deepEqual(task, container);
});
