/**
 * Per-runner operation lock (docs/specs/API-RUNNERS.md, Shared by every route
 * here), app glue, in two kinds of hold:
 *
 * - a job holds the runner alone, through the job starter, for its life;
 * - an instant command takes a shared hold for its call
 *   (lib/runnerOperations.js), so starts never wait for each other.
 *
 * A job is never refused for a command: it takes the runner, then waits for the
 * commands in progress (`runnerCommandsSettled`) before it changes anything. In
 * memory only and synchronous, as the containers' lock.
 */
import { createAppError } from './appErrors.js';

/** @type {Map<string, { job: string | null, shared: number, settled: (() => void)[] }>} runner name → its holds */
const holds = new Map();

function entry(name) {
  let e = holds.get(name);
  if (!e) {
    e = { job: null, shared: 0, settled: [] };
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
    if (e.shared === 0) for (const resolve of e.settled.splice(0)) resolve();
    dropIfFree(name, e);
  };
}

/**
 * Resolves once no command holds `name`: what a job waits for, after it took
 * the runner, before it changes anything. No command takes the runner after
 * the job did, so the wait ends.
 * @param {string} name
 * @returns {Promise<void>}
 */
export function runnerCommandsSettled(name) {
  const e = holds.get(name);
  if (!e || e.shared === 0) return Promise.resolve();
  return new Promise((resolve) => { e.settled.push(resolve); });
}
