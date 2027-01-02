/**
 * A run's log, `run.log` (docs/specs/API-RUNNERS.md, Runs): read with the log
 * readers containers use, and followed to the run's end.
 */
import { isRecordUnreadable } from '../base/index.js';
import {
  readLogFileTail, readLogFileHistory, followLogFile, logFileReadStream,
} from '../containerManager/index.js';
import { readRun, runLogPath } from './runnerStore.js';

export const RUN_LOG_HISTORY_LINES = 500;

const what = (runner, run) => `log of run "${run}" of "${runner}"`;

/** The last `lines` lines of the run's log. */
export async function readRunLogTail(runner, run, lines) {
  return (await readLogFileTail(runLogPath(runner, run), lines, what(runner, run))).lines;
}

/** The last complete lines and the offset a follow continues from. */
export function readRunLogHistory(runner, run) {
  return readLogFileHistory(runLogPath(runner, run), RUN_LOG_HISTORY_LINES, what(runner, run));
}

/**
 * Follow the run's log from `offset`: each new line to `onLine`, and once
 * the run has ended and its last line is out, `onEnd({ outcome, exitCode })`.
 * A record that broke meanwhile can no longer say when that is: the follow ends
 * with `onBroken(err)`. Returns `{ stop() }`.
 */
export function followRunLog(runner, run, offset, { onLine, onEnd, onBroken }) {
  let last = null;
  let broken = null;
  return followLogFile(runLogPath(runner, run), offset, {
    onLine,
    hasEnded: async () => {
      try {
        last = await readRun(runner, run);
      } catch (err) {
        if (isRecordUnreadable(err)) {
          broken = err;
          return true;
        }
        if (err.code !== 'RUNNER_RUN_NOT_FOUND') throw err;
        // The runner was deleted, which kills its runs that are on.
        last = { outcome: last?.state === 'ended' ? last.outcome : 'killed', exitCode: last?.exitCode ?? null };
        return true;
      }
      return last.state === 'ended';
    },
    onEnd: () => (broken ? onBroken(broken) : onEnd({ outcome: last.outcome, exitCode: last.exitCode })),
  });
}

/** The whole log, as a stream. */
export function runLogReadStream(runner, run) {
  return logFileReadStream(runLogPath(runner, run), what(runner, run));
}
