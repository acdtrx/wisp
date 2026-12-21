/**
 * What Wisp's start does for the runs a restart of Wisp, or of the host,
 * left recorded as on (docs/specs/RUNNERS.md, Its states): a run that was
 * `running` is followed again — ended at once, `exited` with its code, when
 * its task ended while Wisp was down, `interrupted` when its task is gone; a
 * run cut while `starting` is followed as `running` when its task runs, and
 * otherwise ended `interrupted`, what its launch made removed. No run is
 * started again. An input a start was receiving is removed. Then what ended
 * runs left in containerd and the netns is swept. A run whose record cannot
 * be read is skipped, and the others of its runner are still followed.
 */
import { log } from '../log.js';
import { adoptRun, reconcileStartingRun, sweepRunLeftovers } from './runLifecycle.js';
import { listRunNames, listRunnerNames, readRun, readRunner, removeInputLeftovers } from './runnerStore.js';

export async function reconcileRunsAtBoot() {
  let names;
  try {
    names = await listRunnerNames();
  } catch (err) {
    log().error({ err: err?.message || err }, '[runners] reading the runners at start failed: their runs are not followed');
    return;
  }
  for (const name of names) {
    let runner;
    let runNames;
    try {
      runner = await readRunner(name);
      await removeInputLeftovers(name);
      runNames = await listRunNames(name);
    } catch (err) {
      log().error({ err: err?.message || err, runner: name }, '[runners] reading a runner at start failed: its runs are not followed');
      continue;
    }
    for (const runName of runNames) {
      try {
        const run = await readRun(name, runName);
        if (run.state === 'running') await adoptRun(runner, run);
        else if (run.state === 'starting') await reconcileStartingRun(runner, run);
      } catch (err) {
        if (err?.code === 'RUNNER_RUN_NOT_FOUND') continue; // removed meanwhile, or a directory with no record
        log().error({ err: err?.message || err, runner: name, run: runName }, '[runners] reconciling a run at start failed: it is not followed');
      }
    }
  }
  try {
    await sweepRunLeftovers();
  } catch (err) {
    log().error({ err: err?.message || err }, '[runners] sweeping what ended runs left failed');
  }
}
