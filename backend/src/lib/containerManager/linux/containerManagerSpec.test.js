/*
 * A container's limits in its OCI spec: a memory limit leaves swap as the host has it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildOCISpec } from './containerManagerSpec.js';

const MiB = 1024 * 1024;

test('a container with a memory limit has that limit only, swap left open', () => {
  const spec = buildOCISpec({ name: 'web', cpuLimit: 1.5, memoryLimitMiB: 256 });
  assert.deepEqual(spec.linux.resources, {
    cpu: { quota: 150000, period: 100000 },
    memory: { limit: 256 * MiB },
  });
});

test('a container with no limit has no resources', () => {
  const spec = buildOCISpec({ name: 'web', cpuLimit: null, memoryLimitMiB: null });
  assert.deepEqual(spec.linux.resources, {});
});

test('noSwap sets swap to none, with a memory limit or without one', () => {
  assert.deepEqual(buildOCISpec({ name: 'w', memoryLimitMiB: 64 }, {}, '', { noSwap: true }).linux.resources, {
    memory: { limit: 64 * MiB },
    unified: { 'memory.swap.max': '0' },
  });
  assert.deepEqual(buildOCISpec({ name: 'w', memoryLimitMiB: null }, {}, '', { noSwap: true }).linux.resources, {
    unified: { 'memory.swap.max': '0' },
  });
});
