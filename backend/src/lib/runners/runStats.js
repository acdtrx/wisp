/**
 * A run's live figures (docs/specs/API-RUNNERS.md, GET …/runs/:run/stats), and
 * how many runs are on over every runner (HOST-MONITORING.md, runningRuns).
 */
import { readOneOffTaskStats } from '../containerManager/index.js';
import { taskIdForMac } from './macPool.js';
import { listRunnerNames, listRuns, readRun, readRunner } from './runnerStore.js';

/**
 * Run `run` of `runner` as its stats stream sends it: its state, and while it is
 * `running` the figures of its task, sampled as a container's are; in any other
 * state those three are null. The memory limit is the one it started with.
 */
export async function sampleRunStats(runner, run) {
  await readRunner(runner);
  const record = await readRun(runner, run);
  const memoryLimitMiB = record.memoryLimitMiB ?? null;
  if (record.state !== 'running' || !record.network?.mac) {
    return { state: record.state, cpuPercent: null, memoryUsageMiB: null, memoryLimitMiB, uptime: null };
  }
  const { cpuPercent, memoryUsageMiB, uptime } = await readOneOffTaskStats(taskIdForMac(record.network.mac));
  return { state: record.state, cpuPercent, memoryUsageMiB, memoryLimitMiB, uptime };
}

/** The runs that are on (starting or running), over every runner, from their records. */
export async function countRunsOn() {
  let count = 0;
  for (const name of await listRunnerNames()) {
    count += (await listRuns(name)).filter((r) => r.state !== 'ended').length;
  }
  return count;
}
