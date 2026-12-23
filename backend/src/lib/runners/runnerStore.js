/**
 * Where runners and runs are stored, and their records read and written
 * (docs/specs/RUNNERS.md): `<root>/<name>/runner.json`, and per run
 * `<root>/<name>/runs/<run>/` with `run.json`, `run.log` and `folders/`.
 * The root is `/var/lib/wisp/runners`; a test points it elsewhere.
 *
 * Every write of one record goes through that record's queue, so two
 * changes that read, change and write it never lose one another's
 * (`updateRunner`, `updateRun`). Writes are atomic (lib/base) and
 * owner-only: runner.json holds secret env values.
 */
import { randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { writeJsonAtomic } from '../base/index.js';
import { createAppError } from '../appErrors.js';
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

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

/** The runner's record; RUNNER_NOT_FOUND when there is none. */
export async function readRunner(name) {
  if (!isRunnerName(name)) throw createAppError('RUNNER_NOT_FOUND', `No runner "${name}"`);
  try {
    return await readJson(join(runnerDir(name), 'runner.json'));
  } catch (err) {
    if (err.code === 'ENOENT') throw createAppError('RUNNER_NOT_FOUND', `No runner "${name}"`);
    throw createAppError('INTERNAL_ERROR', `Cannot read the record of runner "${name}"`, err.message);
  }
}

/** Write a runner's record, in its queue. */
export function writeRunner(name, record) {
  return enqueue(`runner:${name}`, () => writeJsonAtomic(join(runnerDir(name), 'runner.json'), record, { mode: RECORD_MODE }));
}

/**
 * Change a runner's record in its queue: `change(record)` returns the record
 * to write. Resolves the record written.
 */
export function updateRunner(name, change) {
  return enqueue(`runner:${name}`, async () => {
    const next = await change(await readRunner(name));
    await writeJsonAtomic(join(runnerDir(name), 'runner.json'), next, { mode: RECORD_MODE });
    return next;
  });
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
    if (err.code === 'EEXIST') throw createAppError('RUNNER_EXISTS', `A runner "${name}" exists`);
    throw err;
  }
  await mkdir(join(runnerDir(name), 'runs'), 0o700);
}

/** Whether a runner by that name has a directory. */
export async function runnerDirExists(name) {
  try {
    await readdir(runnerDir(name));
    return true;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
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

/** The names of the runners: each directory under the root holding a runner.json. */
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
    if (!entry.isDirectory() || !isRunnerName(entry.name)) continue;
    try {
      await readFile(join(root, entry.name, 'runner.json'));
      names.push(entry.name);
    } catch (err) {
      if (err.code !== 'ENOENT') throw createAppError('INTERNAL_ERROR', `Cannot read the record of runner "${entry.name}"`, err.message);
    }
  }
  return names.sort();
}

/** The run's record; RUNNER_RUN_NOT_FOUND when the runner holds none by that name. */
export async function readRun(runner, run) {
  if (!isRunName(run)) throw createAppError('RUNNER_RUN_NOT_FOUND', `Runner "${runner}" holds no run "${run}"`);
  try {
    return await readJson(join(runDir(runner, run), 'run.json'));
  } catch (err) {
    if (err.code === 'ENOENT') throw createAppError('RUNNER_RUN_NOT_FOUND', `Runner "${runner}" holds no run "${run}"`);
    throw createAppError('INTERNAL_ERROR', `Cannot read the record of run "${run}" of "${runner}"`, err.message);
  }
}

function runKey(runner, run) {
  return `run:${runner}/${run}`;
}

/** Write a run's record, in its queue. */
export function writeRun(runner, run, record) {
  return enqueue(runKey(runner, run), () => writeJsonAtomic(join(runDir(runner, run), 'run.json'), record, { mode: RECORD_MODE }));
}

/**
 * Change a run's record in its queue: `change(record)` returns the record to
 * write. Resolves the record written.
 */
export function updateRun(runner, run, change) {
  return enqueue(runKey(runner, run), async () => {
    const next = await change(await readRun(runner, run));
    await writeJsonAtomic(join(runDir(runner, run), 'run.json'), next, { mode: RECORD_MODE });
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

/** The names of the runner's run directories, whatever their records. */
export async function listRunNames(runner) {
  let entries;
  try {
    entries = await readdir(join(runnerDir(runner), 'runs'), { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw createAppError('INTERNAL_ERROR', `Cannot read the runs of runner "${runner}"`, err.message);
  }
  return entries.filter((e) => e.isDirectory() && isRunName(e.name)).map((e) => e.name);
}

/**
 * The records of the runner's runs, newest first. A directory without a
 * record yet (a start between its mkdir and its first write) is not listed.
 */
export async function listRuns(runner) {
  const runs = [];
  for (const name of await listRunNames(runner)) {
    try {
      runs.push(await readRun(runner, name));
    } catch (err) {
      if (err.code !== 'RUNNER_RUN_NOT_FOUND') throw err;
    }
  }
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
