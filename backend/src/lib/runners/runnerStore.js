/**
 * Where runners and runs are stored, and their records read and written
 * (docs/specs/RUNNERS.md, The runner).
 *
 * Every write of one record goes through that record's queue, so two
 * changes that read, change and write it never lose one another's
 * (`updateRunner`, `updateRun`). Writes are atomic (lib/base) and
 * owner-only: runner.json holds secret env values.
 */
import { randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

import {
  asRecordUnreadable, createBrokenRecordLog, fileErrorReason, isRecordUnreadable, readJsonRecord, recordUnreadableReason, writeJsonAtomic,
} from '../base/index.js';
import { createAppError } from '../appErrors.js';
import { log } from '../log.js';
import { isRunName, isRunnerName } from './runnerNames.js';

let root = '/var/lib/wisp/runners';

/** Point the store at another root (tests). */
export function setRunnersRoot(path) {
  root = path;
}

export function runnersRoot() {
  return root;
}

export function runnerDir(name) {
  return join(root, name);
}

export function runDir(runner, run) {
  return join(root, runner, 'runs', run);
}

export function runLogPath(runner, run) {
  return join(runDir(runner, run), 'run.log');
}

export function runFolderPath(runner, run, folder) {
  return join(runDir(runner, run), 'folders', folder);
}

const RECORD_MODE = 0o600;

/** key → tail of that record's write chain */
const chains = new Map();

/** Run `op` after every earlier op on `key` has settled; resolves or rejects with `op`'s own outcome. */
function enqueue(key, op) {
  const prev = chains.get(key) || Promise.resolve();
  const run = prev.then(op);
  const tail = run.catch(() => { /* surfaced to this op's caller; the chain continues */ });
  chains.set(key, tail);
  tail.then(() => {
    if (chains.get(key) === tail) chains.delete(key);
  });
  return run;
}

const runnerRecordPath = (name) => join(runnerDir(name), 'runner.json');
const runRecordPath = (runner, run) => join(runDir(runner, run), 'run.json');

const noRunner = (name) => createAppError('RUNNER_NOT_FOUND', `No runner "${name}"`);

/**
 * The runner's record; RUNNER_NOT_FOUND when there is none. A broken runner, its record
 * unreadable or its runs not to be listed, throws why, marked (isRecordUnreadable).
 */
export async function readRunner(name) {
  const record = isRunnerName(name) ? await readJsonRecord(runnerRecordPath(name), `record of runner "${name}"`, createAppError) : null;
  if (!record) throw noRunner(name);
  await listRunNames(name);
  return record;
}

/** Whether there is a runner by that name, its record readable or not. */
async function runnerExists(name) {
  if (!isRunnerName(name)) return false;
  try {
    await stat(runnerRecordPath(name));
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return false;
    // Anything else keeps it from being looked at: it is there, and its read says why it is broken.
  }
  return true;
}

/** RUNNER_NOT_FOUND unless there is a runner by that name: all that its delete and its runs need of it, so a broken one passes. */
export async function assertRunnerExists(name) {
  if (!(await runnerExists(name))) throw noRunner(name);
}

/** Write a runner's record, in its queue. */
export function writeRunner(name, record) {
  return enqueue(`runner:${name}`, () => writeJsonAtomic(runnerRecordPath(name), record, { mode: RECORD_MODE }));
}

/**
 * Change a runner's record in its queue: `change(record)` returns the record
 * to write. Resolves the record written.
 */
export function updateRunner(name, change) {
  return enqueue(`runner:${name}`, async () => {
    const next = await change(await readRunner(name));
    await writeJsonAtomic(runnerRecordPath(name), next, { mode: RECORD_MODE });
    return next;
  });
}

/** The refusal of a name that is taken; a broken runner has to be deleted first. */
async function runnerNameTaken(name) {
  try {
    await readRunner(name);
  } catch (err) {
    if (isRecordUnreadable(err)) {
      return createAppError('RUNNER_EXISTS', `Runner "${name}" exists and its record cannot be read: delete it first, or pick another name`);
    }
    if (err.code !== 'RUNNER_NOT_FOUND') throw err;
  }
  return createAppError('RUNNER_EXISTS', `A runner "${name}" exists`);
}

/** Refuse, as RUNNER_EXISTS, a name that has a directory. */
export async function assertRunnerNameFree(name) {
  try {
    await lstat(runnerDir(name));
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  throw await runnerNameTaken(name);
}

/**
 * Make the runner's directory, which must not exist: a non-recursive mkdir
 * refuses a name taken, as RUNNER_EXISTS.
 */
export async function makeRunnerDir(name) {
  await mkdir(root, { recursive: true });
  try {
    await mkdir(runnerDir(name), 0o700);
  } catch (err) {
    if (err.code === 'EEXIST') throw await runnerNameTaken(name);
    throw err;
  }
  await mkdir(join(runnerDir(name), 'runs'), 0o700);
}

const INPUT_STAGING_PREFIX = '.input-';

/** Make a directory, in the runner's, for a start's parts to be staged in while they are received and checked. */
export async function makeInputStagingDir(runner) {
  const dir = join(runnerDir(runner), `${INPUT_STAGING_PREFIX}${randomBytes(6).toString('hex')}`);
  await mkdir(dir, 0o700);
  return dir;
}

/** Remove the inputs a start was staging when Wisp stopped (Wisp's start: nothing is receiving one). */
export async function removeInputLeftovers(runner) {
  for (const entry of await readdir(runnerDir(runner))) {
    if (entry.startsWith(INPUT_STAGING_PREFIX)) await rm(join(runnerDir(runner), entry), { recursive: true, force: true });
  }
}

/** The names of the runners, broken ones too: each directory under the root holding a runner.json. */
export async function listRunnerNames() {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw createAppError('INTERNAL_ERROR', 'Cannot read the runners directory', err.message);
  }
  const names = [];
  for (const entry of entries) {
    if (entry.isDirectory() && await runnerExists(entry.name)) names.push(entry.name);
  }
  return names.sort();
}

const tellBrokenRunners = createBrokenRecordLog((runner, err) => {
  log().warn({ runner, err }, '[runners] a runner\'s record, or its runs, cannot be read: it is listed as broken and passed over (logged once until that changes)');
});

const tellBrokenRuns = createBrokenRecordLog((run, err, runner) => {
  log().warn({ runner, run, err }, '[runners] a run\'s record cannot be read: it is left out of its runner\'s runs (logged once until that changes)');
});

/**
 * Every runner with its record, by name; a broken one with the error its read threw
 * (`unreadable`) in its place. The one read of all the runners' records.
 * @returns {Promise<Array<{ name: string, record: object } | { name: string, unreadable: Error }>>}
 */
export async function readRunners() {
  const runners = [];
  const broken = new Map();
  for (const name of await listRunnerNames()) {
    try {
      runners.push({ name, record: await readRunner(name) });
    } catch (err) {
      if (err.code === 'RUNNER_NOT_FOUND') continue; // deleted since the names were read
      if (!isRecordUnreadable(err)) throw err;
      runners.push({ name, unreadable: err });
      broken.set(name, recordUnreadableReason(err));
    }
  }
  tellBrokenRunners(broken);
  return runners;
}

/** The run's record; RUNNER_RUN_NOT_FOUND when the runner holds none by that name, readJsonRecord's errors when it is broken. */
export async function readRun(runner, run) {
  const record = isRunName(run) ? await readJsonRecord(runRecordPath(runner, run), `record of run "${run}" of "${runner}"`, createAppError) : null;
  if (!record) throw createAppError('RUNNER_RUN_NOT_FOUND', `Runner "${runner}" holds no run "${run}"`);
  return record;
}

function runKey(runner, run) {
  return `run:${runner}/${run}`;
}

/** Write a run's record, in its queue. */
export function writeRun(runner, run, record) {
  return enqueue(runKey(runner, run), () => writeJsonAtomic(runRecordPath(runner, run), record, { mode: RECORD_MODE }));
}

/**
 * Change a run's record in its queue: `change(record)` returns the record to
 * write. Resolves the record written.
 */
export function updateRun(runner, run, change) {
  return enqueue(runKey(runner, run), async () => {
    const next = await change(await readRun(runner, run));
    await writeJsonAtomic(runRecordPath(runner, run), next, { mode: RECORD_MODE });
    return next;
  });
}

/**
 * Make a run's directory, which must not exist: false when the name is taken
 * (a start in the same instant picked it).
 */
export async function makeRunDir(runner, run) {
  try {
    await mkdir(runDir(runner, run), 0o700);
    return true;
  } catch (err) {
    if (err.code === 'EEXIST') return false;
    if (err.code === 'ENOENT') throw createAppError('RUNNER_NOT_FOUND', `No runner "${runner}"`);
    throw err;
  }
}

/** The names of the runner's run directories, whatever their records. What keeps them from being listed makes the runner a broken one. */
export async function listRunNames(runner) {
  let entries;
  try {
    entries = await readdir(join(runnerDir(runner), 'runs'), { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw asRecordUnreadable(createAppError('INTERNAL_ERROR', `Cannot read the runs of runner "${runner}"`, fileErrorReason(err)));
  }
  return entries.filter((e) => e.isDirectory() && isRunName(e.name)).map((e) => e.name);
}

/**
 * The records of the runner's runs, newest first. A directory without a
 * record yet (a start between its mkdir and its first write) is not listed,
 * and neither is a run whose record is broken.
 */
export async function listRuns(runner) {
  const runs = [];
  const broken = new Map();
  for (const name of await listRunNames(runner)) {
    try {
      runs.push(await readRun(runner, name));
    } catch (err) {
      if (err.code === 'RUNNER_RUN_NOT_FOUND') continue;
      if (!isRecordUnreadable(err)) throw err;
      broken.set(name, recordUnreadableReason(err));
    }
  }
  tellBrokenRuns(broken, runner);
  return runs.sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0));
}

/**
 * Remove a directory of Wisp's and all it holds. A run's process may have
 * left folders nothing can be removed from (mode 000, read-only), so those
 * are opened (u+rwx) first. Not after a refusal: `rm` goes on removing the
 * rest of the tree once it has rejected.
 */
export async function removeTree(path) {
  await openFolders(path);
  await rm(path, { recursive: true, force: true });
}

/**
 * Remove a runner's directory and all it holds, its runner.json last: a removal that
 * fails leaves the runner listed, and its delete can be run again.
 */
export async function removeRunnerDir(name) {
  const dir = runnerDir(name);
  await openFolders(dir);
  for (const entry of await readdir(dir)) {
    if (entry !== 'runner.json') await rm(join(dir, entry), { recursive: true, force: true });
  }
  await rm(dir, { recursive: true, force: true });
}

/**
 * Give the owner rwx on `dir` and every folder under it that lacks it, never
 * through a symbolic link; what is gone meanwhile is passed over. A folder
 * that has it is left alone: it can be root's, whose mode Wisp cannot change.
 */
async function openFolders(dir) {
  let entries;
  try {
    if (((await lstat(dir)).mode & 0o700) !== 0o700) await chmod(dir, 0o700);
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) await openFolders(join(dir, entry.name));
  }
}

/**
 * Give the owner what it lacks to read `target` and all under it: the read
 * bit of a file, read and enter of a folder. Nothing else changes, and a
 * symbolic link is never followed. Nothing at `target` is nothing to do.
 * An entry that cannot be read or changed (a path deeper than the system
 * takes) is passed over, and the rest is opened: `passedOver(path, err)` is
 * told of each.
 * @param {string} target
 * @param {(path: string, err: Error) => void} passedOver
 */
export async function openForReading(target, passedOver) {
  let names = [];
  try {
    const st = await lstat(target);
    const needed = st.isDirectory() ? 0o500 : st.isFile() ? 0o400 : 0;
    if ((st.mode & needed) !== needed) await chmod(target, (st.mode & 0o7777) | needed);
    if (st.isDirectory()) names = await readdir(target);
  } catch (err) {
    if (err.code !== 'ENOENT') passedOver(target, err);
    return;
  }
  for (const name of names) await openForReading(join(target, name), passedOver);
}
