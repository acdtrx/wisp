/**
 * A run's output (docs/specs/RUNNERS.md, Output): each kept folder's content
 * as a `.tar.gz` made as it is sent, what a start takes for a folder. A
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

async function* folderEntries(dir, st, archivePath) {
  yield* tarHeader({ path: archivePath, kind: 'directory', mode: st.mode, mtime: seconds(st) });
  yield* withOwnerAccess(dir, st, 0o500, () => folderContents(dir, `${archivePath}/`));
}

/** What is in `dir`, each entry's path in the archive starting with `prefix`. */
async function* folderContents(dir, prefix) {
  const names = (await readdir(dir)).sort();
  for (const name of names) {
    const full = path.join(dir, name);
    const entryPath = `${prefix}${name}`;
    const entry = await lstat(full);
    if (entry.isDirectory()) {
      yield* folderEntries(full, entry, entryPath);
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

async function* folderTar(key, dir) {
  const release = await takeFetchTurn(key);
  try {
    let st = null;
    try {
      st = await lstat(dir);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err; // the run ended before its folders were made: nothing to send
    }
    if (st) yield* withOwnerAccess(dir, st, 0o500, () => folderContents(dir, ''));
    yield tarEnd();
  } finally {
    release();
  }
}

/** Refuse the fetch of a run that is on, and of a folder it did not keep. */
async function assertFetchable(runnerName, runName, folder) {
  await readRunner(runnerName);
  const run = await readRun(runnerName, runName);
  if (run.state !== 'ended') {
    throw createAppError('RUNNER_RUN_STILL_ON', `Run "${runName}" of "${runnerName}" has not ended: its output is fetched once it has`);
  }
  if (!run.folders.some((f) => f.keep && f.name === folder)) {
    throw createAppError('RUNNER_OUTPUT_NOT_FOUND', `Run "${runName}" of "${runnerName}" has no kept folder named "${folder}"`);
  }
}

/**
 * A kept folder of a run (GET …/output/:folder): its content as a `.tar.gz`
 * stream, and `markFetched()`, which records the folder's `fetchedAt` once
 * the whole archive was sent. Refused RUNNER_RUN_STILL_ON while the run is
 * on, RUNNER_OUTPUT_NOT_FOUND for a folder it did not keep.
 * @returns {Promise<{ stream: import('node:stream').Readable, markFetched: () => Promise<void> }>}
 */
export async function openRunFolder(runnerName, runName, folder) {
  await assertFetchable(runnerName, runName, folder);
  const tar = Readable.from(folderTar(`${runnerName}/${runName}`, runFolderPath(runnerName, runName, folder)));
  const gzip = createGzip();
  tar.on('error', (err) => gzip.destroy(err));
  return {
    stream: tar.pipe(gzip),
    markFetched: async () => {
      const fetchedAt = new Date().toISOString();
      await updateRun(runnerName, runName, (r) => ({ ...r, folders: r.folders.map((f) => (f.name === folder ? { ...f, fetchedAt } : f)) }));
      announceRunner(runnerName, { list: false });
    },
  };
}
