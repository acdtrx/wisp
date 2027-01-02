/**
 * What Wisp's start does in containerd (app glue), once per start, when
 * containerd first answers, and the one step that is done again each time
 * containerd was away (docs/specs/CONTAINERS-LIFECYCLE.md, When the backend
 * starts; docs/specs/RUNNERS.md, A run). That is before the port opens, or later
 * with commands arriving beside it: each step leaves alone what was begun since
 * Wisp started.
 */
import {
  isContainerdConnected, subscribeContainerdConnect, subscribeContainerdReconnect,
  closeEndedRuns, removeImageImportNamesAtBackendBoot, resumeStalePausedContainersAtBackendBoot,
  startAutostartContainersAtBackendBoot,
} from './containerManager/index.js';
import { sweepRunsAtBoot } from './runners/index.js';

/**
 * In order: an ended run is closed before a start allocates the next, and a paused
 * container is resumed before autostart reads the states.
 */
const STEPS = [
  removeImageImportNamesAtBackendBoot,
  closeEndedRuns,
  resumeStalePausedContainersAtBackendBoot,
  startAutostartContainersAtBackendBoot,
  sweepRunsAtBoot,
];

async function runSteps(opts) {
  for (const step of STEPS) {
    if (opts.signal.aborted) return;
    await step(opts);
  }
}

/**
 * Run the steps: now, when Wisp is connected to containerd (resolves once they
 * are done), or else beside the rest at its first connect, and at no later one
 * (resolves at once). From then on, each time containerd was away, the runs that
 * ended meanwhile are closed.
 * @param {{ log: object, signal: AbortSignal }} opts - `signal`: Wisp is stopping. No step
 *   starts after it, and the one that runs ends at its next container or run
 */
export async function runContainerBootSteps({ log, signal }) {
  let steps = null;
  subscribeContainerdReconnect(async () => {
    // Not beside the steps: a container whose run is being closed is busy, and autostart passes it over.
    await Promise.allSettled([steps]);
    if (!signal.aborted) await closeEndedRuns({ log, signal });
  });
  if (isContainerdConnected()) {
    steps = runSteps({ log, signal });
    await steps;
    return;
  }
  log.info('containerd does not answer: what the start does for containers and runs waits for it');
  const unsubscribe = subscribeContainerdConnect(async () => {
    unsubscribe();
    if (signal.aborted) return;
    log.info('containerd answers: doing what the start left for containers and runs');
    steps = runSteps({ log, signal });
    await steps;
  });
}
