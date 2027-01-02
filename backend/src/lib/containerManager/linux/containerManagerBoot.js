/**
 * The container passes of Wisp's start: closing the runs whose process ended
 * meanwhile, resuming a task an interrupted backup left paused, and autostart.
 * They run once, when containerd first answers,
 * which can be after the port opened (lib/containerBootSteps.js): each container is
 * acted on under the embedder's operation lock. One a command holds is passed
 * over, but for its run, which is closed when that command ends. `signal` ends a pass between two containers.
 */
import { readContainerConfig } from './containerManagerConfigIo.js';
import { tryAcquireOperationLock } from './containerOperationGuard.js';
import { listContainers } from './containerManagerList.js';
import { getTaskState, resumeContainer } from './containerManagerLifecycle.js';
import { wasStartedOrStopped } from './containerManagerRestartState.js';
import { closeEndedRun } from './containerManagerRunEnd.js';
import { startContainer } from './containerManagerStart.js';

/**
 * Close the run of every container whose process ended while Wisp was not there
 * to see it. Best-effort: logs and continues per container.
 * @param {{ log: object, signal: AbortSignal }} opts
 */
export async function closeEndedRunsAtBackendBoot({ log, signal }) {
  let list;
  try {
    list = await listContainers();
  } catch (err) {
    log.warn({ err }, 'Closing ended runs: listContainers failed');
    return;
  }
  for (const c of list) {
    if (signal.aborted) return;
    if (c.state !== 'running' && c.state !== 'paused') await closeEndedRun(c.name);
  }
}

/**
 * Start every container with autostart enabled that is not already running.
 * Best-effort: logs and continues on per-container failure. One started or
 * stopped through Wisp since it started is left as that command left it.
 * @param {{ log: object, signal: AbortSignal }} opts
 */
export async function startAutostartContainersAtBackendBoot({ log, signal }) {
  let list;
  try {
    list = await listContainers();
  } catch (err) {
    log.warn({ err }, 'Container autostart: listContainers failed');
    return;
  }

  for (const c of list) {
    if (signal.aborted) return;
    if (c.state === 'running') continue;

    let autostart = false;
    try {
      autostart = (await readContainerConfig(c.name)).autostart === true;
    } catch (err) {
      // Deleted since the list was read: nothing to start.
      if (err.code !== 'CONTAINER_NOT_FOUND') log.warn({ err, container: c.name }, 'Container autostart: its configuration could not be read');
      continue;
    }
    if (!autostart) continue;

    const release = tryAcquireOperationLock(c.name, 'autostart');
    if (!release) {
      log.info({ container: c.name }, 'Container autostart skipped: another operation on the container is in progress');
      continue;
    }
    try {
      if (wasStartedOrStopped(c.name)) {
        log.info({ container: c.name }, 'Container autostart skipped: it was started or stopped since Wisp started');
        continue;
      }
      await startContainer(c.name);
    } catch (err) {
      log.warn({ err, container: c.name }, 'Container autostart failed');
    } finally {
      release();
    }
  }
}

/**
 * Resume any container whose task a backup left paused when a crash cut it.
 * Wisp exposes no user-facing pause: a task is only ever paused around a
 * backup's archive, under the container's lock, so one paused with the lock
 * free has nobody left to resume it. Best-effort: logs and continues per container.
 * @param {{ log: object, signal: AbortSignal }} opts
 */
export async function resumeStalePausedContainersAtBackendBoot({ log, signal }) {
  let list;
  try {
    list = await listContainers();
  } catch (err) {
    log.warn({ err }, 'Stale-pause recovery: listContainers failed');
    return;
  }

  for (const c of list) {
    if (signal.aborted) return;
    if (c.state !== 'paused') continue;
    const release = tryAcquireOperationLock(c.name, 'resume');
    if (!release) {
      log.info({ container: c.name }, 'Paused container left as it is: another operation on it is in progress');
      continue;
    }
    try {
      // The backup that had it paused when the list was read may have ended since.
      if ((await getTaskState(c.name))?.status !== 'PAUSED') continue;
      await resumeContainer(c.name);
      log.info({ container: c.name }, 'Resumed container left paused by an interrupted backup');
    } catch (err) {
      log.warn({ err, container: c.name }, 'Failed to resume stale paused container');
    } finally {
      release();
    }
  }
}
