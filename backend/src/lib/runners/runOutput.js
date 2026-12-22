/**
 * A run's output (docs/specs/RUNNERS.md, Output): each kept folder's content
 * as a `.tar.gz` made as it is sent, what a start takes for a folder, or one
 * file of it by its path. A symbolic link is archived as a link, never
 * followed; what is neither a file, a folder nor a link (a socket, a fifo the
 * process left) is left out.
 *
 * A fetch only reads: what the run's user could not read was opened when the
 * run ended (openForReading), so any number of fetches go on together.
 */
import { constants, createReadStream } from 'node:fs';
import { lstat, open, readdir, readlink } from 'node:fs/promises';
import path from 'node:path';
import { pipeline, Readable } from 'node:stream';
import { createGzip } from 'node:zlib';

import { createAppError } from '../appErrors.js';
import { log } from '../log.js';

import { announceRunner } from './runnerEvents.js';
import { readRun, readRunner, runFolderPath, updateRun } from './runnerStore.js';
import { tarEnd, tarHeader, tarPadding } from './tarArchive.js';

const seconds = (st) => Math.floor(st.mtimeMs / 1000);

/** What is at `target`, by lstat; null for nothing, or a name too long for anything to have. */
async function statAt(target) {
  try {
    return await lstat(target);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENAMETOOLONG') return null;
    throw err;
  }
}

async function* folderEntries(dir, st, archivePath) {
  yield* tarHeader({ path: archivePath, kind: 'directory', mode: st.mode, mtime: seconds(st) });
  yield* folderContents(dir, `${archivePath}/`);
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
      yield* fileContents(full, entry.size);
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

async function* folderTar(dir) {
  // A run that ended before its folders were made has nothing to send.
  if (await statAt(dir)) yield* folderContents(dir, '');
  yield tarEnd();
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
  const tar = Readable.from(folderTar(runFolderPath(runnerName, runName, folder)));
  const gzip = createGzip();
  // A client that goes away destroys gzip, and pipeline then the tar, which
  // closes the file it was reading. A failure is gzip's own error.
  pipeline(tar, gzip, () => {});
  return {
    stream: gzip,
    markFetched: async () => {
      const fetchedAt = new Date().toISOString();
      await updateRun(runnerName, runName, (r) => ({ ...r, folders: r.folders.map((f) => (f.name === folder ? { ...f, fetchedAt } : f)) }));
      announceRunner(runnerName, { list: false });
    },
  };
}

/**
 * Open the file at `segments` under `dir`, each folder on the way a real one.
 * Null when no file is there: nothing, a folder, a link, or a link on the way.
 * @returns {Promise<{ handle: import('node:fs/promises').FileHandle, size: number } | null>}
 */
async function openFileAt(dir, segments) {
  let target = dir;
  for (const segment of segments) {
    if (!(await statAt(target))?.isDirectory()) return null;
    target = path.join(target, segment);
  }
  const st = await statAt(target);
  if (!st?.isFile()) return null;
  return { handle: await open(target, constants.O_RDONLY | constants.O_NOFOLLOW), size: st.size };
}

/**
 * One file of a kept folder (GET …/output/:folder/*), `filePath` its path in
 * the folder. Refused VALIDATION_FAILED for a path with an empty segment, `.`
 * or `..`, RUNNER_OUTPUT_NOT_FOUND when no file is there, and as
 * `openRunFolder` is.
 * @returns {Promise<{ stream: import('node:stream').Readable, size: number, fileName: string }>}
 */
export async function openRunFile(runnerName, runName, folder, filePath) {
  const segments = filePath.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) {
    throw createAppError('VALIDATION_FAILED', `"${filePath}" is not a file's path in the folder: it has an empty segment, "." or ".."`);
  }
  await assertFetchable(runnerName, runName, folder);
  // A NUL is in no file's name, and lstat takes none.
  const file = filePath.includes('\0') ? null : await openFileAt(runFolderPath(runnerName, runName, folder), segments);
  if (!file) throw createAppError('RUNNER_OUTPUT_NOT_FOUND', `The folder "${folder}" of run "${runName}" has no file at "${filePath}"`);
  return { stream: file.handle.createReadStream(), size: file.size, fileName: segments.at(-1) };
}
