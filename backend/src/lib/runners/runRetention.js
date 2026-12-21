/**
 * Which runs a runner keeps (docs/specs/RUNNERS.md, Retention): its newest
 * `keepRuns` ended runs, by when they started. A run that is on is never
 * removed and does not count. Applied at every start.
 */
import { log } from '../log.js';

import { announceRunner } from './runnerEvents.js';
import { isRunOn } from './runLifecycle.js';
import { listRuns, removeTree, runDir } from './runnerStore.js';

/**
 * The names of the ended runs past the newest `keepRuns`.
 * @param {{ name: string, state: string, startedAt: string }[]} runs
 * @param {number} keepRuns
 * @returns {string[]}
 */
export function runsPastRetention(runs, keepRuns) {
  return runs
    .filter((r) => r.state === 'ended')
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
    .slice(keepRuns)
    .map((r) => r.name);
}

/** Remove the runner's ended runs past its `keepRuns`, each with its record, its log and its kept folders. */
export async function removeRunsPastRetention(runner) {
  const names = runsPastRetention(await listRuns(runner.name), runner.keepRuns);
  let removed = 0;
  for (const name of names) {
    if (isRunOn(runner.name, name)) continue;
    try {
      await removeTree(runDir(runner.name, name));
      removed += 1;
    } catch (err) {
      log().warn({ err: err?.message || err, runner: runner.name, run: name }, '[runners] removing a run past the runner\'s keepRuns failed');
    }
  }
  if (removed) announceRunner(runner.name);
}
