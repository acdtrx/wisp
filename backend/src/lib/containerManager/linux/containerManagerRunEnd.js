/**
 * The end of a container's run when its process ended without a command that
 * ends it (docs/specs/CONTAINERS-CONFIG.md, Runs and logs).
 *
 * The run is closed under the container's operation lock: a start that holds it
 * may already have allocated the next run, which must stay open.
 */
import { containerState } from './containerManagerConnection.js';
import { acquireOperationLockWhenFree, tryAcquireOperationLock } from './containerOperationGuard.js';
import { getTaskState } from './containerManagerLifecycle.js';
import { findCurrentRunId, finalizeRun } from './containerManagerLogs.js';
import { timestampToDate } from './containerTask.js';

const OPERATION = 'exit handling';

/**
 * How the newest task's process ended, or null when that one has not: `exit` as
 * it was seen, or what containerd still holds. With no task left (the host was
 * restarted) neither the moment nor the code is known.
 */
function endOf(task, exit) {
  if (exit) return !task || Number(task.pid) === exit.pid ? exit : null;
  if (!task) return { exitCode: null, endedAt: null };
  return task.status === 'STOPPED'
    ? { exitCode: Number(task.exitStatus ?? 0), endedAt: timestampToDate(task.exitedAt) }
    : null;
}

async function closeHolding(release, name, exit) {
  try {
    const runId = await findCurrentRunId(name);
    if (!runId) return;
    const end = endOf(await getTaskState(name), exit);
    if (!end) return;
    await finalizeRun(name, runId, end);
    containerState.logger?.info?.({ container: name, exitCode: end.exitCode, runId }, 'Container\'s process ended on its own — run closed');
  } catch (err) {
    containerState.logger?.warn?.({ err, container: name }, 'Closing the run of a container whose process ended failed');
  } finally {
    release();
  }
}

/**
 * Close the open run of `name`, whose process ended, unless a newer task runs.
 * Resolves once it is done; while another operation holds the container it
 * resolves at once, and the run is closed when that operation ends. A failure is
 * logged, never thrown.
 * @param {string} name
 * @param {{ pid: number, exitCode: number, endedAt: Date | null } | null} [exit] - the
 *   exit that was seen; null asks containerd
 */
export async function closeEndedRun(name, exit = null) {
  const release = tryAcquireOperationLock(name, OPERATION);
  if (release) {
    await closeHolding(release, name, exit);
    return;
  }
  acquireOperationLockWhenFree(name, OPERATION).then((lateRelease) => closeHolding(lateRelease, name, exit));
}
