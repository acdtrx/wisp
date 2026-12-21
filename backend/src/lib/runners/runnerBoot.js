/**
 * What Wisp's start does for the runs a restart of Wisp, or of the host,
 * left recorded as on (docs/specs/RUNNERS.md, Its states): a run that was
 * `running` is followed again — ended at once, `exited` with its code, when
 * its task ended while Wisp was down, `interrupted` when its task is gone; a
 * run cut while `starting` is ended `interrupted`, what its launch made
 * removed. No run is started again. An input a start was receiving is
 * removed.
 */
import { log } from '../log.js';
import { adoptRun, endCutLaunch } from './runLifecycle.js';
import { listRunnerNames, listRuns, readRunner, removeInputLeftovers } from './runnerStore.js';

export async function reconcileRunsAtBoot() {
  let names;
  try {
    names = await listRunnerNames();
  } catch (err) {
    log().error({ err: err?.message || err }, '[runners] reading the runners at start failed: their runs are not followed');
    return;
  }
  for (const name of names) {
    try {
      const runner = await readRunner(name);
      await removeInputLeftovers(name);
      for (const run of await listRuns(name)) {
        if (run.state === 'running') await adoptRun(runner, run);
        else if (run.state === 'starting') await endCutLaunch(runner, run);
      }
    } catch (err) {
      log().error({ err: err?.message || err, runner: name }, '[runners] reconciling a runner\'s runs at start failed');
    }
  }
}
