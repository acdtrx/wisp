/**
 * Per-run container log files, under <containerDir>/runs/:
 *   <runId>.log   — stdout+stderr from containerd-shim-runc-v2 for one task run
 *   <runId>.json  — sidecar metadata: { runId, startedAt, endedAt, exitCode, imageDigest }
 *
 * `runId` is the start's ISO timestamp made filesystem-safe (YYYY-MM-DDTHH-mm-ss-SSSZ).
 * The current run is the one with `endedAt === null`. Each new run prunes the
 * oldest beyond RUN_RETENTION.
 */
import { readFile, readdir, mkdir, stat, open, unlink } from 'node:fs/promises';

import { writeJsonAtomic } from '../../base/index.js';
import { containerError, containerState } from './containerManagerConnection.js';
import { announceContainerChange } from './containerManagerChange.js';
import {
  getContainerRunsDir, getRunLogPath, getRunMetaPath, RUN_ID_REGEX,
} from './containerPaths.js';
import {
  readLogFileTail, readLogFileHistory, followLogFile, logFileReadStream,
} from './logFiles.js';

const RUN_RETENTION = 10;
const HISTORY_TAIL_LINES = 500;

/** Build the filesystem-safe runId for a given instant (default now). */
function makeRunId(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-');
}

async function readRunMeta(name, runId) {
  try {
    const raw = await readFile(getRunMetaPath(name, runId), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null; // a run without readable metadata is listed with none (the caller's null)
  }
}

async function writeRunMeta(name, runId, meta) {
  await writeJsonAtomic(getRunMetaPath(name, runId), meta);
}

async function listRunIds(name) {
  let entries;
  try {
    entries = await readdir(getContainerRunsDir(name));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const ids = new Set();
  for (const entry of entries) {
    if (entry.endsWith('.log')) {
      const id = entry.slice(0, -4);
      if (RUN_ID_REGEX.test(id)) ids.add(id);
    } else if (entry.endsWith('.json')) {
      const id = entry.slice(0, -5);
      if (RUN_ID_REGEX.test(id)) ids.add(id);
    }
  }
  return [...ids].sort(); // lexicographic == chronological for this format
}

/** A run file prune could not remove stays on disk: said in the journal, the prune goes on. */
function logPruneFailure(err, name, runId) {
  if (err.code === 'ENOENT') return;
  containerState.logger?.warn?.({ err, container: name, runId }, 'Could not remove an old run file');
}

/** Prune runs beyond RUN_RETENTION (oldest first). */
async function pruneOldRuns(name) {
  const all = await listRunIds(name);
  if (all.length <= RUN_RETENTION) return;
  const toDelete = all.slice(0, all.length - RUN_RETENTION);
  await Promise.all(toDelete.flatMap((id) => [
    unlink(getRunLogPath(name, id)).catch((err) => logPruneFailure(err, name, id)),
    unlink(getRunMetaPath(name, id)).catch((err) => logPruneFailure(err, name, id)),
  ]));
}

/**
 * List runs for a container. Newest first.
 * Returns: [{ runId, startedAt, endedAt, exitCode, imageDigest, logSizeBytes }]
 */
export async function listContainerRuns(name) {
  const ids = await listRunIds(name);
  const runs = [];
  for (const runId of ids) {
    const meta = await readRunMeta(name, runId);
    let logSizeBytes = 0;
    try {
      const info = await stat(getRunLogPath(name, runId));
      logSizeBytes = info.size;
    } catch { /* log may be missing */ }
    runs.push({
      runId,
      startedAt: meta?.startedAt ?? null,
      endedAt: meta?.endedAt ?? null,
      exitCode: typeof meta?.exitCode === 'number' ? meta.exitCode : null,
      imageDigest: meta?.imageDigest ?? null,
      logSizeBytes,
    });
  }
  runs.reverse();
  return runs;
}

/**
 * Resolve a runId: if provided, validate; otherwise return the newest run
 * (current if any task is running, else most recent completed). Returns null
 * when no runs exist.
 */
export async function resolveRunId(name, runId) {
  if (runId) {
    if (!RUN_ID_REGEX.test(runId)) {
      throw containerError('CONTAINER_RUN_NOT_FOUND', `Invalid runId "${runId}"`);
    }
    try {
      await stat(getRunLogPath(name, runId));
    } catch {
      throw containerError('CONTAINER_RUN_NOT_FOUND', `Run "${runId}" not found for "${name}"`);
    }
    return runId;
  }
  const ids = await listRunIds(name);
  return ids.length ? ids[ids.length - 1] : null;
}

/**
 * Return the currently-active runId (endedAt === null) if any.
 */
export async function findCurrentRunId(name) {
  const ids = await listRunIds(name);
  for (let i = ids.length - 1; i >= 0; i--) {
    const meta = await readRunMeta(name, ids[i]);
    if (meta && meta.endedAt == null) return ids[i];
  }
  return null;
}

/**
 * Read the last N lines from a specific run's log (all when `tailLines` is 0),
 * blank lines dropped. `totalSize` is the log's byte size.
 */
export async function getContainerRunLogs(name, runId, tailLines = HISTORY_TAIL_LINES) {
  return readLogFileTail(getRunLogPath(name, runId), tailLines, `run log for "${name}"`);
}

/**
 * History for the live log view: the last `tailLines` complete lines of a
 * run and the byte `offset` the live tail continues from (readLogFileHistory).
 * @returns {Promise<{ lines: string[], offset: number }>}
 */
export async function readRunLogHistory(name, runId, tailLines = HISTORY_TAIL_LINES) {
  return readLogFileHistory(getRunLogPath(name, runId), tailLines, `run log for "${name}"`);
}

/**
 * Allocate a new run: create runs/ if missing, write the initial sidecar (endedAt=null),
 * prune oldest beyond retention, and return { runId, logPath }.
 */
export async function createNewRun(name, { imageDigest = null } = {}) {
  const runsDir = getContainerRunsDir(name);
  await mkdir(runsDir, { recursive: true });

  const startedAt = new Date();
  const runId = makeRunId(startedAt);

  // Touch the log file so it exists when the shim opens it (file:// URI).
  const fh = await open(getRunLogPath(name, runId), 'a');
  await fh.close();

  await writeRunMeta(name, runId, {
    runId,
    startedAt: startedAt.toISOString(),
    endedAt: null,
    exitCode: null,
    imageDigest: imageDigest || null,
  });

  await pruneOldRuns(name);

  return { runId, logPath: getRunLogPath(name, runId) };
}

/**
 * Mark a run finished: set endedAt + exitCode, and announce the container's change. No-op if runId is missing or already finalized.
 * @param {{ exitCode?: number | null, endedAt?: Date | null }} [end] - `endedAt`: when the
 *   process ended; now when that is not known
 */
export async function finalizeRun(name, runId, { exitCode = null, endedAt = null } = {}) {
  if (!runId) return;
  const meta = await readRunMeta(name, runId);
  if (!meta) return;
  if (meta.endedAt) return; // already finalized
  const updated = {
    ...meta,
    endedAt: (endedAt ?? new Date()).toISOString(),
    exitCode: typeof exitCode === 'number' ? exitCode : null,
  };
  await writeRunMeta(name, runId, updated);
  announceContainerChange(name);
}

/**
 * Stream lines appended to a run's log from byte `fromOffset` on — the
 * `offset` of the `readRunLogHistory` call the caller showed (followLogFile).
 * A trailing line without its newline is held until the newline arrives, or
 * until the run has ended (its sidecar's `endedAt`). Returns a { stop() } handle.
 */
export function streamContainerRunLogs(name, runId, fromOffset, onLine) {
  return followLogFile(getRunLogPath(name, runId), fromOffset, {
    onLine,
    hasEnded: async () => (await readRunMeta(name, runId))?.endedAt != null,
  });
}

/**
 * Create a read stream for a run's log (used for file download).
 */
export function createRunLogReadStream(name, runId) {
  return logFileReadStream(getRunLogPath(name, runId), `run log for "${name}"`);
}
