/**
 * A run's output (docs/specs/RUNNERS.md, Output): its kept folders, each at
 * the top level under its name, as one `.tar.gz` made as it is sent. A
 * symbolic link is archived as a link, never followed; what is neither a
 * file, a folder nor a link (a socket, a fifo the process left) is left out.
 */
import { createReadStream } from 'node:fs';
import { lstat, readdir, readlink } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createGzip } from 'node:zlib';

import { createAppError } from '../appErrors.js';
import { log } from '../log.js';

import { announceRunner } from './runnerEvents.js';
import { readRun, readRunner, runFolderPath, updateRun } from './runnerStore.js';
import { tarEnd, tarHeader, tarPadding } from './tarArchive.js';

const seconds = (st) => Math.floor(st.mtimeMs / 1000);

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
      let sent = 0;
      if (entry.size > 0) {
        for await (const chunk of createReadStream(full, { start: 0, end: entry.size - 1 })) {
          sent += chunk.length;
          yield chunk;
        }
      }
      // A file that shrank since its header is padded to the size the header gave.
      if (sent < entry.size) yield Buffer.alloc(entry.size - sent);
      const pad = tarPadding(entry.size);
      if (pad) yield pad;
    } else {
      log().warn({ path: full }, '[runners] the output leaves out an entry that is neither a file, a folder nor a link');
    }
  }
}

async function* outputTar(folders) {
  for (const { name, dir } of folders) yield* folderEntries(dir, name);
  yield tarEnd();
}

/**
 * The output archive of the kept folders given, as a gzip stream.
 * @param {{ name: string, dir: string }[]} folders
 * @returns {import('node:stream').Readable}
 */
function outputArchiveStream(folders) {
  const tar = Readable.from(outputTar(folders));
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
    stream: outputArchiveStream(kept),
    markFetched: async () => {
      await updateRun(runnerName, runName, (r) => ({ ...r, outputFetchedAt: new Date().toISOString() }));
      announceRunner(runnerName, { list: false });
    },
  };
}
