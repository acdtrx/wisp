/**
 * A run's output (docs/specs/RUNNERS.md, Output): its kept folders, each at
 * the top level under its name, as one `.tar.gz` made as it is sent. A
 * symbolic link is archived as a link, never followed; what is neither a
 * file, a folder nor a link (a socket, a fifo the process left) is left out.
 *
 * Each entry carries its mode as the run left it. A file the owner cannot
 * read, or a folder the owner cannot list or enter, is opened up for as long
 * as it is read and given its mode back after: every one is the deploy
 * user's, as Wisp is. The fetches of one run are made one after the other,
 * so none sees the modes another opened up.
 */
import { createReadStream } from 'node:fs';
import { chmod, lstat, readdir, readlink } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createGzip } from 'node:zlib';

import { createAppError } from '../appErrors.js';
import { log } from '../log.js';

import { announceRunner } from './runnerEvents.js';
import { readRun, readRunner, runFolderPath, updateRun } from './runnerStore.js';
import { tarEnd, tarHeader, tarPadding } from './tarArchive.js';

const seconds = (st) => Math.floor(st.mtimeMs / 1000);

/** The mode bits a chmod sets, of an lstat's mode. */
const modeBits = (st) => st.mode & 0o7777;

/**
 * Give the owner `needed` on `target` (a real file or folder, as lstat said)
 * while `use` runs, then its mode back; a mode that already has them is left.
 */
async function* withOwnerAccess(target, st, needed, use) {
  const lacking = (st.mode & needed) !== needed;
  if (lacking) await chmod(target, modeBits(st) | needed);
  try {
    yield* use();
  } finally {
    if (lacking) {
      await chmod(target, modeBits(st)).catch((err) => {
        log().warn({ err: err?.message || err, path: target }, '[runners] giving an output entry its mode back failed');
      });
    }
  }
}

/** "runner/run" → the fetch of its output in progress, which the next one waits for. */
const fetches = new Map();

async function takeFetchTurn(key) {
  const before = fetches.get(key) ?? Promise.resolve();
  let done;
  const mine = new Promise((resolve) => { done = resolve; });
  const turn = before.then(() => mine);
  fetches.set(key, turn);
  await before;
  return () => {
    done();
    if (fetches.get(key) === turn) fetches.delete(key);
  };
}

async function* folderEntries(dir, archivePath) {
  let st;
  try {
    st = await lstat(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return; // the run ended before its folders were made: nothing to send
    throw err;
  }
  if (!st.isDirectory()) return;
  yield* tarHeader({ path: archivePath, kind: 'directory', mode: st.mode, mtime: seconds(st) });
  yield* withOwnerAccess(dir, st, 0o500, () => folderContents(dir, archivePath));
}

async function* folderContents(dir, archivePath) {
  const names = (await readdir(dir)).sort();
  for (const name of names) {
    const full = path.join(dir, name);
    const entryPath = `${archivePath}/${name}`;
    const entry = await lstat(full);
    if (entry.isDirectory()) {
      yield* folderEntries(full, entryPath);
    } else if (entry.isSymbolicLink()) {
      yield* tarHeader({ path: entryPath, kind: 'symlink', mode: entry.mode, mtime: seconds(entry), linkpath: await readlink(full) });
    } else if (entry.isFile()) {
      yield* tarHeader({ path: entryPath, kind: 'file', mode: entry.mode, size: entry.size, mtime: seconds(entry) });
      yield* withOwnerAccess(full, entry, 0o400, () => fileContents(full, entry.size));
    } else {
      log().warn({ path: full }, '[runners] the output leaves out an entry that is neither a file, a folder nor a link');
    }
  }
}

async function* fileContents(full, size) {
  let sent = 0;
  if (size > 0) {
    for await (const chunk of createReadStream(full, { start: 0, end: size - 1 })) {
      sent += chunk.length;
      yield chunk;
    }
  }
  // A file that shrank since its header is padded to the size the header gave.
  if (sent < size) yield Buffer.alloc(size - sent);
  const pad = tarPadding(size);
  if (pad) yield pad;
}

async function* outputTar(key, folders) {
  const release = await takeFetchTurn(key);
  try {
    for (const { name, dir } of folders) yield* folderEntries(dir, name);
    yield tarEnd();
  } finally {
    release();
  }
}

/**
 * The output archive of the kept folders given, as a gzip stream.
 * @param {string} key - the run's, to take its turn among its fetches
 * @param {{ name: string, dir: string }[]} folders
 * @returns {import('node:stream').Readable}
 */
function outputArchiveStream(key, folders) {
  const tar = Readable.from(outputTar(key, folders));
  const gzip = createGzip();
  tar.on('error', (err) => gzip.destroy(err));
  return tar.pipe(gzip);
}

/**
 * A run's output (GET …/output): its kept folders as a `.tar.gz` stream,
 * and `markFetched()`, which records `outputFetchedAt` once the whole
 * archive was sent. Refused RUNNER_RUN_STILL_ON while the run is on.
 * @returns {Promise<{ stream: import('node:stream').Readable, markFetched: () => Promise<void> }>}
 */
export async function openRunOutput(runnerName, runName) {
  await readRunner(runnerName);
  const run = await readRun(runnerName, runName);
  if (run.state !== 'ended') {
    throw createAppError('RUNNER_RUN_STILL_ON', `Run "${runName}" of "${runnerName}" has not ended: its output is fetched once it has`);
  }
  const kept = (run.folders ?? []).filter((f) => f.keep).map((f) => ({ name: f.name, dir: runFolderPath(runnerName, runName, f.name) }));
  return {
    stream: outputArchiveStream(`${runnerName}/${runName}`, kept),
    markFetched: async () => {
      await updateRun(runnerName, runName, (r) => ({ ...r, outputFetchedAt: new Date().toISOString() }));
      announceRunner(runnerName, { list: false });
    },
  };
}
