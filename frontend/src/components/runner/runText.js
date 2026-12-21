/**
 * How a run's state reads on the runner pages (docs/specs/UI-RUNNER.md, A run's state
 * in the table), pure.
 */

const OUTCOME_TEXT = {
  stopped: 'Stopped',
  killed: 'Killed',
  failed: 'Failed to start',
  interrupted: 'Interrupted',
};

/** Whether the run is on: starting or running, a stop asked or not. */
export const runIsOn = (run) => run.state === 'starting' || run.state === 'running';

/** A run's state, or its outcome once it ended: "Running", "Stopping", "Exited 1"… */
export function runStateText(run) {
  if (run.state === 'starting') return 'Starting';
  if (run.state === 'running') return run.stopRequestedAt ? 'Stopping' : 'Running';
  if (run.outcome === 'exited') return run.exitCode == null ? 'Exited' : `Exited ${run.exitCode}`;
  return OUTCOME_TEXT[run.outcome] ?? 'Ended';
}

/**
 * The tone the state is shown in: `running` while it is on, `failed` for an exit that
 * was not 0 and a start that failed, `ended` for every other end.
 */
export function runStateTone(run) {
  if (runIsOn(run)) return 'running';
  if (run.outcome === 'failed' || (run.outcome === 'exited' && run.exitCode != null && run.exitCode !== 0)) return 'failed';
  return 'ended';
}

/** The text colour of each tone. */
export const RUN_TONE_CLASS = {
  running: 'text-status-running',
  failed: 'text-status-stopped',
  ended: 'text-text-secondary',
};

/** The header's count of a runner's runs that are on: "2 runs on", "No run on". */
/** The run that ended last, by its end (the list is by start: a long run can end after a later one), or null. */
export function lastEndedRun(runs) {
  let last = null;
  for (const run of runs) {
    if (runIsOn(run) || !run.endedAt) continue;
    if (!last || Date.parse(run.endedAt) > Date.parse(last.endedAt)) last = run;
  }
  return last;
}

export function runsOnText(count) {
  if (!count) return 'No run on';
  return count === 1 ? '1 run on' : `${count} runs on`;
}

/** How long a run lasted, or has lasted so far (`now` while it is on), as "1 h 4 min",
 *  "3 min 2 s", "12 s"; null before it has a start. */
export function runLength(run, now = Date.now()) {
  const start = Date.parse(run.startedAt);
  if (!Number.isFinite(start)) return null;
  const end = run.endedAt ? Date.parse(run.endedAt) : now;
  const seconds = Math.max(0, Math.round((end - start) / 1000));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h} h ${m} min`;
  if (m > 0) return `${m} min ${s} s`;
  return `${s} s`;
}
