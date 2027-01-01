/**
 * What Wisp's start does for the runs left recorded as on
 * (docs/specs/RUNNERS.md, A run), in two steps. Before the port opens, whether
 * containerd answers or not, each is taken up (adoptRun, holdCutStart): from then
 * on a run without a handle is one that ended, and one started since is no
 * concern of the start's. Once containerd answers, the starts Wisp's stop cut are
 * settled, and what ended runs left in containerd and the netns is swept.
 */
import { log } from '../log.js';
import { adoptRun, holdCutStart, settleCutStarts, sweepRunLeftovers } from './runLifecycle.js';
import { listRunNames, listRunnerNames, readRun, removeInputLeftovers } from './runnerStore.js';

/**
 * Take up every run recorded as on, and remove the inputs starts were
 * receiving. A record that cannot be read is skipped, and the others are still
 * taken up.
 */
export async function takeUpRunsAtBoot() {
  let names;
  try {
    names = await listRunnerNames();
  } catch (err) {
    log().error({ err: err?.message || err }, '[runners] reading the runners at start failed: their runs are not followed');
    return;
  }
  for (const name of names) {
    let runNames;
    try {
      await removeInputLeftovers(name);
      runNames = await listRunNames(name);
    } catch (err) {
      log().error({ err: err?.message || err, runner: name }, '[runners] reading a runner\'s runs at start failed: they are not followed');
      continue;
    }
    for (const runName of runNames) {
      try {
        const run = await readRun(name, runName);
        if (run.state === 'running') await adoptRun(name, run);
        else if (run.state === 'starting') holdCutStart(name, run);
      } catch (err) {
        if (err?.code === 'RUNNER_RUN_NOT_FOUND') continue; // a directory with no record
        log().error({ err: err?.message || err, runner: name, run: runName }, '[runners] taking up a run at start failed: it is not followed');
      }
    }
  }
}

/**
 * Settle the cut starts, then sweep: once per start of Wisp, when containerd
 * first answers (lib/containerBootSteps.js).
 * @param {{ signal: AbortSignal }} opts
 */
export async function settleRunsAtBoot({ signal }) {
  await settleCutStarts({ signal });
  if (signal.aborted) return;
  try {
    await sweepRunLeftovers({ signal });
  } catch (err) {
    log().error({ err: err?.message || err }, '[runners] sweeping what ended runs left failed');
  }
}
