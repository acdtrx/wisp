/**
 * What Wisp's start does in containerd (app glue), once per start, when
 * containerd first answers (docs/specs/CONTAINERS-LIFECYCLE.md, When the backend
 * starts; docs/specs/RUNNERS.md, A run). That is before the port opens, or later
 * with commands arriving beside it: each step leaves alone what was begun since
 * Wisp started.
 */
import {
  isContainerdConnected, subscribeContainerdConnect,
  closeEndedRunsAtBackendBoot, removeImageImportNamesAtBackendBoot, resumeStalePausedContainersAtBackendBoot,
  startAutostartContainersAtBackendBoot,
} from './containerManager/index.js';
import { sweepRunsAtBoot } from './runners/index.js';

/**
 * In order: an ended run is closed before a start allocates the next, and a paused
 * container is resumed before autostart reads the states.
 */
const STEPS = [
  removeImageImportNamesAtBackendBoot,
  closeEndedRunsAtBackendBoot,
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
 * (resolves at once).
 * @param {{ log: object, signal: AbortSignal }} opts - `signal`: Wisp is stopping. No step
 *   starts after it, and the one that runs ends at its next container or run
 */
export async function runContainerBootSteps({ log, signal }) {
  if (isContainerdConnected()) {
    await runSteps({ log, signal });
    return;
  }
  log.info('containerd does not answer: what the start does for containers and runs waits for it');
  const unsubscribe = subscribeContainerdConnect(async () => {
    unsubscribe();
    if (signal.aborted) return;
    log.info('containerd answers: doing what the start left for containers and runs');
    await runSteps({ log, signal });
  });
}
