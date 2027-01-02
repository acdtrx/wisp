/**
 * Container stats: CPU usage, memory, uptime.
 * Uses containerd Tasks.Metrics gRPC call.
 */
import {
  containerState, getClient, callUnary, unpackAny,
} from './containerManagerConnection.js';
import { getTaskState } from './containerManagerLifecycle.js';
import { containerTaskStatusToUi, taskPid } from './containerTask.js';
import { processUptimeMsFromProc } from './procUptime.js';
import { sampleForRate } from '../../base/index.js';

/* The last CPU sample of each task, with its process: a sample of another process (a
 * restarted container, the next run on a one-off task's id) is never compared with. */
const prevStats = new Map();

/** Drop the task's last sample: its next figure is a first one. */
export function forgetContainerStats(name) {
  prevStats.delete(name);
}

/**
 * A container's state and figures. The figures are sampled only while it runs: in any
 * other state they are null, never zeros, and `pid` is null when no process runs
 * (taskPid). The CPU figure is since the last sample: null on the first one of its
 * process, and on the first after a pause in watching.
 */
export async function getContainerStats(name) {
  const task = await getTaskState(name);
  const state = containerTaskStatusToUi(task);
  const pid = taskPid(task);

  if (state !== 'running') {
    prevStats.delete(name);
    return { state, cpuPercent: null, memoryUsageMiB: null, uptime: null, pid };
  }

  // A Metrics call that fails fails the read: the figures are missing, never zeros.
  let cpuPercent = null;
  let memoryUsageMiB = 0;
  const metricsRes = await callUnary(getClient('tasks'), 'metrics', {
    filters: [`id==${name}`],
  });
  const data = metricsRes.metrics?.length > 0 ? unpackAny(metricsRes.metrics[0].data) : null;
  if (data) {
    // cgroups v2 metrics format
    if (data.cpu?.usageUsec != null) {
      const now = Date.now();
      const cpuUsec = Number(data.cpu.usageUsec);
      const prev = sampleForRate(prevStats.get(name), now);
      if (prev && prev.pid === pid) {
        const elapsedMs = now - prev.at;
        const cpuDeltaUsec = cpuUsec - prev.cpuUsec;
        if (elapsedMs > 0) {
          const percent = Math.min(100, Math.max(0, (cpuDeltaUsec / (elapsedMs * 1000)) * 100));
          cpuPercent = Math.round(percent * 10) / 10;
        }
      }
      prevStats.set(name, { at: now, cpuUsec, pid });
    }

    if (data.memory?.usage != null) {
      memoryUsageMiB = Math.round(Number(data.memory.usage) / (1024 * 1024));
    }
  }

  let uptime = pid ? await processUptimeMsFromProc(pid) : null;
  if (uptime == null) {
    const startTime = containerState.containerStartTimes.get(name);
    uptime = startTime ? Date.now() - startTime : null;
  }

  return {
    state,
    cpuPercent,
    memoryUsageMiB,
    uptime,
    pid,
  };
}
