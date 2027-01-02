/** A run's live figures (GET …/runs/:run/stats; docs/specs/API-RUNNERS.md, Runs). */
import { readOneOffTaskStats } from '../containerManager/index.js';
import { taskIdForMac } from './macPool.js';
import { assertRunnerExists, readRun } from './runnerStore.js';

/**
 * Run `run` of `runner` as its stats stream sends it: its state, and while it is
 * `running` the figures of its task, sampled as a container's are; in any other
 * state those three are null. The memory limit is the one it started with.
 */
export async function sampleRunStats(runner, run) {
  await assertRunnerExists(runner);
  const record = await readRun(runner, run);
  const memoryLimitMiB = record.memoryLimitMiB ?? null;
  if (record.state !== 'running' || !record.network?.mac) {
    return { state: record.state, cpuPercent: null, memoryUsageMiB: null, memoryLimitMiB, uptime: null };
  }
  const { cpuPercent, memoryUsageMiB, uptime } = await readOneOffTaskStats(taskIdForMac(record.network.mac));
  return { state: record.state, cpuPercent, memoryUsageMiB, memoryLimitMiB, uptime };
}

