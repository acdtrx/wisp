/**
 * Per-runner operation lock (Wisp glue), in two kinds of hold:
 *
 * - a **job** (create, image update, delete) holds the runner alone, through
 *   the job starter (`subject: { type: 'runner' }`), for the job's life;
 * - an **instant command** (a start, a stop, a kill, an edit) takes a shared
 *   hold for its call (lib/runnerOperations.js): any number of them at once,
 *   so starts never wait for each other.
 *
 * A shared hold while a job holds the runner is refused with 409
 * `RUNNER_BUSY` naming the job; a job while shared holds are in place is
 * refused the same way (docs/specs/API-RUNNERS.md, Jobs on a runner). No
 * route takes it. In-memory only, and synchronous, as the containers' lock.
 */
import { createAppError } from './appErrors.js';

/** @type {Map<string, { job: string | null, shared: number }>} runner name → its holds */
const holds = new Map();

function entry(name) {
  let e = holds.get(name);
  if (!e) {
    e = { job: null, shared: 0 };
    holds.set(name, e);
  }
  return e;
}

function dropIfFree(name, e) {
  if (e.job === null && e.shared === 0) holds.delete(name);
}

function busyError(name, what) {
  return createAppError(
    'RUNNER_BUSY',
    `Runner "${name}" is busy (${what} in progress)`,
    `Another operation (${what}) is running on this runner — retry when it finishes`,
  );
}

/**
 * Hold `name` alone for a job, or throw RUNNER_BUSY naming what holds it.
 * @param {string} name
 * @param {string} label - the job's operation, named in a 409
 * @returns {() => void} release — idempotent
 */
export function acquireRunnerJobLock(name, label) {
  const e = entry(name);
  if (e.job !== null) throw busyError(name, e.job);
  if (e.shared > 0) throw busyError(name, 'a command on its runs');
  e.job = label;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    e.job = null;
    dropIfFree(name, e);
  };
}

/**
 * Take a shared hold on `name` for an instant command, or throw RUNNER_BUSY
 * naming the job that holds it.
 * @param {string} name
 * @returns {() => void} release — idempotent
 */
export function acquireRunnerSharedHold(name) {
  const e = entry(name);
  if (e.job !== null) {
    const label = e.job;
    dropIfFree(name, e);
    throw busyError(name, label);
  }
  e.shared += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    e.shared -= 1;
    dropIfFree(name, e);
  };
}

/**
 * Run `fn` under a shared hold on `name`; released when `fn` settles.
 * @template T
 * @param {string} name
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withRunnerSharedHold(name, fn) {
  const release = acquireRunnerSharedHold(name);
  try {
    return await fn();
  } finally {
    release();
  }
}
