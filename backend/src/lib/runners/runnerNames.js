/**
 * The names of runners and runs (docs/specs/RUNNERS.md): a runner's by a
 * container's rules and at most 40 characters; a run's, two words picked at
 * random, free among the runs its runner holds.
 */
import { randomInt } from 'node:crypto';

import { createAppError } from '../appErrors.js';
import { runnerNameSchema, runNameSchema } from '../validation.js';
import { ADJECTIVES, NOUNS } from './runNameWords.js';

const RUNNER_NAME_RE = new RegExp(runnerNameSchema.pattern);
const RUN_NAME_RE = new RegExp(runNameSchema.pattern);

export function isRunnerName(name) {
  return typeof name === 'string' && name.length <= runnerNameSchema.maxLength && RUNNER_NAME_RE.test(name);
}

export function isRunName(name) {
  return typeof name === 'string' && name.length <= runNameSchema.maxLength && RUN_NAME_RE.test(name);
}

/** Random tries before the free names are counted out. */
const RANDOM_TRIES = 32;

/**
 * A name for a new run: `<adjective>-<noun>` at random, none of `taken`.
 * After a few taken picks the free names are counted out and one of them
 * picked, so a runner holding most names still gets one at once. With every
 * name taken it throws CONFIG_ERROR: its `keepRuns` keeps more runs than
 * there are names.
 * @param {Set<string>} taken - the names of the runs the runner holds
 * @param {(n: number) => number} [pick] - an integer in [0, n), for tests
 */
export function pickRunName(taken, pick = randomInt) {
  for (let i = 0; i < RANDOM_TRIES; i++) {
    const name = `${ADJECTIVES[pick(ADJECTIVES.length)]}-${NOUNS[pick(NOUNS.length)]}`;
    if (!taken.has(name)) return name;
  }
  const free = [];
  for (const adjective of ADJECTIVES) {
    for (const noun of NOUNS) {
      const name = `${adjective}-${noun}`;
      if (!taken.has(name)) free.push(name);
    }
  }
  if (free.length === 0) {
    throw createAppError(
      'CONFIG_ERROR',
      `Every run name is taken: the runner holds ${taken.size} runs`,
      'Lower the runner\'s keepRuns so that older runs are removed',
    );
  }
  return free[pick(free.length)];
}
