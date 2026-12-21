/*
 * A container's limits in its OCI spec: no swap, with a memory limit or without one.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildOCISpec } from './containerManagerSpec.js';

const MiB = 1024 * 1024;

test('a container with a memory limit has it on RAM, and no swap', () => {
  const spec = buildOCISpec({ name: 'web', cpuLimit: 1.5, memoryLimitMiB: 256 });
  assert.deepEqual(spec.linux.resources, {
    cpu: { quota: 150000, period: 100000 },
    memory: { limit: 256 * MiB },
    unified: { 'memory.swap.max': '0' },
  });
});

test('a container with no limit has no swap either', () => {
  const spec = buildOCISpec({ name: 'web', cpuLimit: null, memoryLimitMiB: null });
  assert.deepEqual(spec.linux.resources, { unified: { 'memory.swap.max': '0' } });
});
