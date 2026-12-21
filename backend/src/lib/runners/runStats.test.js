/*
 * A run's live figures (docs/specs/API-RUNNERS.md, GET …/runs/:run/stats) and
 * the count of runs that are on (HOST-MONITORING.md): with the container
 * manager mocked (node --test --experimental-test-module-mocks), a running
 * run's figures are its task's, every other state's are null, and the count
 * is read from the run records.
 */
import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const asked = [];
mock.module(new URL('../containerManager/index.js', import.meta.url).href, {
  exports: {
    readOneOffTaskStats: async (id) => {
      asked.push(id);
      return { cpuPercent: 12.5, memoryUsageMiB: 40, uptime: 5000 };
    },
  },
});

const { countRunsOn, sampleRunStats } = await import('./runStats.js');
const { makeRunDir, makeRunnerDir, setRunnersRoot, writeRun, writeRunner } = await import('./runnerStore.js');

const dir = mkdtempSync(path.join(tmpdir(), 'wisp-run-stats-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));
setRunnersRoot(path.join(dir, 'runners'));

async function run(runner, name, fields) {
  await makeRunDir(runner, name);
  await writeRun(runner, name, {
    name, state: 'ended', memoryLimitMiB: 256, network: { interface: 'br0', mac: '0a:00:00:00:00:07', ip: null, ip6: null }, ...fields,
  });
}

test('a running run sends its task\'s figures and its memory limit; another state, null figures', async () => {
  await makeRunnerDir('a');
  await writeRunner('a', { name: 'a', folders: [] });
  await run('a', 'brave-otter', { state: 'running' });
  await run('a', 'calm-heron', { state: 'starting', memoryLimitMiB: null });
  await run('a', 'dark-lynx', { state: 'ended' });

  assert.deepEqual(await sampleRunStats('a', 'brave-otter'), {
    state: 'running', cpuPercent: 12.5, memoryUsageMiB: 40, memoryLimitMiB: 256, uptime: 5000,
  });
  assert.deepEqual(asked, ['run-0a0000000007']);
  assert.deepEqual(await sampleRunStats('a', 'calm-heron'), {
    state: 'starting', cpuPercent: null, memoryUsageMiB: null, memoryLimitMiB: null, uptime: null,
  });
  assert.deepEqual(await sampleRunStats('a', 'dark-lynx'), {
    state: 'ended', cpuPercent: null, memoryUsageMiB: null, memoryLimitMiB: 256, uptime: null,
  });
  assert.equal(asked.length, 1);
  await assert.rejects(sampleRunStats('a', 'gone-run'), { code: 'RUNNER_RUN_NOT_FOUND' });
  await assert.rejects(sampleRunStats('nobody', 'brave-otter'), { code: 'RUNNER_NOT_FOUND' });
});

test('the runs that are on are counted over every runner, from their records', async () => {
  await makeRunnerDir('b');
  await writeRunner('b', { name: 'b', folders: [] });
  await run('b', 'eager-mole', { state: 'running' });
  await run('b', 'fair-wren', { state: 'ended' });
  // a: one running, one starting; b: one running.
  assert.equal(await countRunsOn(), 3);
});
