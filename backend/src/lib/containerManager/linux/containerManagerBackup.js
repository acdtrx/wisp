/**
 * Container backup and restore.
 *
 * A backup is a single `data.tar.gz` of the container directory plus a
 * sibling `manifest.json` (uncompressed for inspection):
 *
 *   <dest>/containers/<name>/<timestamp>/
 *     ├── manifest.json
 *     └── data.tar.gz   (tar of container.json + files/ + runs/)
 *
 * The container's writable rootfs is ephemeral (re-prepared from the image
 * on every start — see `startExistingContainer`), so there's no analog to
 * a VM's qcow2 disk to capture. State that survives stop/start lives only
 * in Local mounts (`files/<mountName>/`), which travel with the dir.
 *
 * Running containers are backed up without stopping: the task is paused
 * (cgroup freezer) for the duration of the archive and resumed in a finally
 * block, giving a point-in-time capture. `manifest.origin` records whether
 * a backup was taken manually or by the scheduler (retention only ever
 * prunes scheduled backups).
 *
 * Restore creates an independent copy under a new name with a fresh MAC.
 * The image referenced in `container.json` is re-pulled if not already in
 * containerd's content store. Storage-sourced mounts are preserved
 * verbatim — `assertBindSourcesReady` surfaces any missing storage at
 * start time with a clear 503 (`CONTAINER_MOUNT_SOURCE_NOT_MOUNTED`),
 * which is the right place to address the host-specific config drift.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  access, chmod, constants, mkdir, readFile, readdir, realpath, rename, rm, rmdir, stat,
} from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { dirname, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';

import { containerError, containerState, getClient, callUnary, packAny } from './containerManagerConnection.js';
import {
  CONTAINERS_BACKUP_DIRNAME, getContainerDir, getContainerFilesDir, getContainersPath, pathUnder,
} from './containerPaths.js';
import {
  getTaskState, cleanupTask, pauseContainer, resumeContainer,
} from './containerManagerLifecycle.js';
import { noteIntentionalStop } from './containerManagerRestartState.js';
import {
  notifyContainerConfigWrite, readContainerConfig, readContainerConfigFile, writeContainerConfig,
} from './containerManagerConfigIo.js';
import { writeJsonAtomic } from '../../base/index.js';
import { generateContainerMac, resolveContainerResolvConf } from './containerManagerNetwork.js';
import { validateContainerName } from './containerValidation.js';
import { pullImage } from './containerManagerPull.js';
import { buildOCISpec, OCI_SPEC_TYPE_URL } from './containerManagerSpec.js';
import { assertContainerNameAvailable, RUNTIME_NAME } from './containerManagerCreate.js';
import { SNAPSHOTTER } from './containerManagerSnapshot.js';
import { resolveDeviceSpecs } from './containerDeviceNode.js';
import { resolveMount } from './containerPaths.js';
import { getImageDigest, resolveContainerImageRef } from './containerManagerImages.js';
import { validateAndNormalizeMounts } from './containerManagerMounts.js';
import { validateAndNormalizeDevices } from './containerManagerDevices.js';
import { createStallWatchdog, stallMinutes, killProcessGroup } from '../../storage/index.js';

/* tar runs as long as the data is big: no total cap, but it is killed after
 * this long without progress (CODING-RULES §6) — bytes out of tar when
 * archiving (the container stays frozen meanwhile, hence the shorter bound),
 * GNU tar's checkpoint dots when restoring. */
const BACKUP_TAR_STALL_MS = 5 * 60_000;
const RESTORE_TAR_STALL_MS = 10 * 60_000;

/* A backup holds container.json (secret env values in plaintext) and the
 * mount data, so it is owner-only: the timestamp directory 0700, every file in
 * it 0600, set at creation. A restored container directory gets the 0700 of a
 * live one. On a filesystem without Unix modes (CIFS, vfat) the mount options
 * decide instead. */
const BACKUP_DIR_MODE = 0o700;
const BACKUP_FILE_MODE = 0o600;
const CONTAINER_DIR_MODE = 0o700;

/** VM backups' sibling namespace under each backup root (vmManager-owned). */
const VMS_BACKUP_DIRNAME = 'vms';

function backupTimestamp() {
  return new Date().toISOString().replace(/:/g, '-').replace(/\..+/, '');
}

/**
 * Remove a directory a failed or finished step leaves behind. A failure is
 * logged, not thrown: the step's own outcome is what the caller sees.
 */
async function removeLeftoverDir(dir) {
  await rm(dir, { recursive: true, force: true }).catch((err) => {
    containerState.logger?.warn?.({ err, dir }, 'Could not remove a leftover backup or restore directory');
  });
}

async function dirTotalBytes(dirPath) {
  let total = 0;
  async function walk(p) {
    let entries;
    try {
      entries = await readdir(p, { withFileTypes: true });
    } catch {
      return; // the total is the progress bar's estimate: what cannot be read is not counted
    }
    for (const e of entries) {
      const full = join(p, e.name);
      if (e.isDirectory()) {
        await walk(full);
      } else if (e.isFile()) {
        try {
          const s = await stat(full);
          total += s.size;
        } catch { /* the total is the progress bar's estimate: what cannot be read is not counted */ }
      }
    }
  }
  await walk(dirPath);
  return total;
}

/**
 * tar -cf - <baseName> -C <parent> | gzip > <destPath>, with progress.
 * Tracks bytes flowing OUT of tar (uncompressed) so percent matches
 * the pre-walked totalBytes denominator.
 */
async function tarGzipDir(parent, baseName, destPath, totalBytes, onProgress) {
  // A process group of its own, so a stall kills everything tar started.
  const tar = spawn('tar', ['-cf', '-', '-C', parent, baseName], {
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });

  let stderrBuf = '';
  tar.stderr.on('data', (d) => { stderrBuf += d.toString(); });
  const watchdog = createStallWatchdog({
    stallMs: BACKUP_TAR_STALL_MS,
    onStall: () => killProcessGroup(tar),
  });

  let lastPct = -1;
  const counter = new Transform({
    transform(chunk, _enc, cb) {
      watchdog.poke();
      counter.bytes = (counter.bytes || 0) + chunk.length;
      if (typeof onProgress === 'function' && totalBytes > 0) {
        const pct = Math.min(100, Math.round((counter.bytes / totalBytes) * 100));
        /* once per integer percent, not per chunk */
        if (pct !== lastPct) {
          lastPct = pct;
          onProgress(pct);
        }
      }
      cb(null, chunk);
    },
  });

  const gzip = createGzip();
  const out = createWriteStream(destPath, { mode: BACKUP_FILE_MODE });

  const tarExitPromise = new Promise((resolve, reject) => {
    tar.on('error', reject);
    tar.on('exit', (code, signal) => {
      if (watchdog.fired) reject(new Error(`tar made no progress for ${stallMinutes(BACKUP_TAR_STALL_MS)} and was stopped`));
      else if (code === 0) resolve();
      else reject(new Error(`tar exited ${code ?? signal}: ${stderrBuf.trim() || 'unknown'}`));
    });
  });

  try {
    await Promise.all([
      pipeline(tar.stdout, counter, gzip, out),
      tarExitPromise,
    ]);
  } catch (err) {
    // The tar exit names a stall; a pipeline error from the same kill would not.
    throw watchdog.fired ? await tarExitPromise.catch((e) => e) : err;
  } finally {
    watchdog.stop();
  }
}

/**
 * Untar a gzipped archive into `destDir`. GNU tar prints a dot every 1000
 * records (~10 MB) on stdout (`--checkpoint-action=dot`): the progress the
 * stall watchdog watches.
 */
async function untarGzipTo(archivePath, destDir) {
  // tar -z forks (a reader and gzip), which hold its pipes too: a process
  // group of its own, and a stall kills the whole group.
  const tar = spawn('tar', ['-xzf', archivePath, '-C', destDir, '--checkpoint=1000', '--checkpoint-action=dot'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  let stderrBuf = '';
  const watchdog = createStallWatchdog({
    stallMs: RESTORE_TAR_STALL_MS,
    onStall: () => killProcessGroup(tar),
  });
  tar.stdout.on('data', watchdog.poke);
  tar.stderr.on('data', (d) => { watchdog.poke(); stderrBuf += d.toString(); });
  try {
    await new Promise((resolve, reject) => {
      tar.on('error', reject);
      tar.on('exit', (code, signal) => {
        if (watchdog.fired) reject(new Error(`tar made no progress for ${stallMinutes(RESTORE_TAR_STALL_MS)} and was stopped`));
        else if (code === 0) resolve();
        else reject(new Error(`tar exited ${code ?? signal}: ${stderrBuf.replace(/^\.+/gm, '').trim() || 'unknown'}`));
      });
    });
  } finally {
    watchdog.stop();
  }
}

async function ensureWritableDir(p) {
  try {
    await access(p, constants.R_OK | constants.W_OK);
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw containerError('BACKUP_DEST_NOT_FOUND', `Backup destination not found: ${p}`, err.message);
    }
    throw containerError('BACKUP_DEST_NOT_WRITABLE', `Backup destination not writable: ${p}`, err.message);
  }
}

/**
 * Prepare the container's task for a consistent archive and report whether
 * this call paused it. A RUNNING task is frozen (cgroup freezer) so nothing
 * writes to the container dir while tar reads it — a point-in-time capture
 * equivalent to a power cut, which apps recover from by design. A STOPPED
 * task is deleted as before; CREATED / no-task dirs are already quiescent.
 * An already-PAUSED task is left as found (we didn't pause it, we won't
 * resume it). Transient states are rejected — retry when they settle.
 */
async function freezeForBackup(name) {
  const task = await getTaskState(name);
  if (!task) return false;
  const st = task.status;
  if (st === 'STOPPED') {
    await cleanupTask(name);
    return false;
  }
  if (st === 'CREATED' || st === 'PAUSED') return false;
  if (st === 'RUNNING') {
    await pauseContainer(name);
    return true;
  }
  throw containerError(
    'CONTAINER_TASK_TRANSIENT',
    `Container "${name}" is in a transient state (${st.toLowerCase()}) — retry in a moment`,
  );
}

/**
 * Create a backup of a container at `<destinationPath>/containers/<name>/<timestamp>/`.
 * A running container is paused for the duration of the archive and resumed
 * automatically; stopped containers are archived cold.
 *
 * @param {string} name
 * @param {string} destinationPath - existing backup root (already validated by route)
 * @param {{ onProgress?: (e: { step: string, percent?: number, currentFile?: string }) => void,
 *           origin?: 'manual' | 'scheduled' }} [options]
 * @returns {Promise<{ path: string, timestamp: string }>}
 */
export async function createContainerBackup(name, destinationPath, { onProgress, origin = 'manual' } = {}) {
  if (!destinationPath || !destinationPath.startsWith('/')) {
    throw containerError('BACKUP_DEST_NOT_FOUND', 'Invalid backup destination path');
  }
  await ensureWritableDir(destinationPath);

  const config = await readContainerConfig(name);

  const containerDir = getContainerDir(name);
  const containersRoot = getContainersPath();

  const timestamp = backupTimestamp();
  const containerBackupsDir = pathUnder(destinationPath, CONTAINERS_BACKUP_DIRNAME, name);
  await mkdir(containerBackupsDir, { recursive: true });
  const backupDir = pathUnder(containerBackupsDir, timestamp);
  // Non-recursive so this run provably owns the directory: the failure
  // cleanup below removes it, and must never remove (or write into) a backup
  // another run made in the same second.
  try {
    await mkdir(backupDir, BACKUP_DIR_MODE);
  } catch (err) {
    if (err.code === 'EEXIST') {
      throw containerError(
        'BACKUP_EXISTS',
        `A backup of "${name}" named ${timestamp} already exists at this destination — retry in a moment`,
      );
    }
    throw err;
  }

  const emit = (step, data = {}) => {
    if (typeof onProgress === 'function') onProgress({ step, ...data });
  };

  /* Freeze as late as possible — destination validation and dir creation
   * above run while the container is still live, keeping the paused window
   * to just measure + tar. */
  let totalBytes = 0;
  const archivePath = join(backupDir, 'data.tar.gz');
  try {
    emit('pausing', { percent: 0, currentFile: 'Pausing container…' });
    const wePaused = await freezeForBackup(name);
    try {
      emit('measuring', { percent: 0, currentFile: 'Measuring contents…' });
      totalBytes = await dirTotalBytes(containerDir);

      emit('archiving', { percent: 0, currentFile: `Archiving ${name}` });
      await tarGzipDir(
        containersRoot,
        name,
        archivePath,
        totalBytes,
        (pct) => emit('archiving', { percent: pct, currentFile: `Archiving ${name}` }),
      );
    } finally {
      if (wePaused) {
        emit('resuming', { currentFile: 'Resuming container…' });
        try {
          await resumeContainer(name);
        } catch (err) {
          /* The task may have been killed/deleted while frozen; the archive is
           * still valid and a tar failure must not be masked — log and move on. */
          containerState.logger?.warn?.(
            { err, container: name },
            'Failed to resume container after backup',
          );
        }
      }
    }
  } catch (err) {
    /* Don't leave an empty/partial backup dir behind (it would be skipped by
     * listings but still consume disk). */
    await removeLeftoverDir(backupDir);
    throw err;
  }

  let archiveBytes = 0;
  try { archiveBytes = (await stat(archivePath)).size; } catch { /* size is informational; the manifest records 0 */ }

  const manifest = {
    type: 'container',
    schemaVersion: 1,
    name,
    timestamp,
    origin: origin === 'scheduled' ? 'scheduled' : 'manual',
    image: config.image || null,
    imageDigest: config.imageDigest || null,
    sourceBytes: totalBytes,
    archiveBytes,
    sizeBytes: archiveBytes,
  };
  try {
    await writeJsonAtomic(join(backupDir, 'manifest.json'), manifest, { mode: BACKUP_FILE_MODE });
  } catch (err) {
    /* Without its manifest the directory is no backup (listings skip it) — remove it. */
    await removeLeftoverDir(backupDir);
    throw err;
  }

  /* Completion is the resolved promise — no `done` progress event (only the
   * caller's job completion may emit the terminal `done`). */
  emit('manifest', { percent: 100, currentFile: 'Backup complete' });
  return { path: backupDir, timestamp };
}

/**
 * List container backups under each destination's `containers/` subdirectory.
 *
 * @param {Array<{ id: string, path: string, label: string }>} destinations - Caller-supplied roots; `id` is opaque (the route layer maps it to/from the API's `destinationId`).
 * @param {string} [containerName] - optional filter
 * @returns {Promise<Array<{ name: string, timestamp: string, destinationId: string, destinationLabel: string, path: string, sizeBytes?: number, image?: string | null }>>} - `path` is internal; routes drop it before serializing.
 */
export async function listContainerBackups(destinations, containerName = null) {
  const results = [];
  for (const dest of (Array.isArray(destinations) ? destinations : [])) {
    const basePath = dest && typeof dest.path === 'string' ? dest.path : null;
    const label = dest && typeof dest.label === 'string' ? dest.label : 'Backup';
    const destId = dest && typeof dest.id === 'string' ? dest.id : null;
    if (!basePath || !basePath.startsWith('/') || !destId) continue;

    const containersRoot = join(basePath, CONTAINERS_BACKUP_DIRNAME);
    let nameDirs;
    try {
      nameDirs = await readdir(containersRoot, { withFileTypes: true });
    } catch {
      /* No containers/ subdir at this destination — nothing to list. */
      continue;
    }

    for (const nd of nameDirs) {
      if (!nd.isDirectory()) continue;
      const cName = nd.name;
      if (containerName != null && containerName !== '' && cName !== containerName) continue;

      const cPath = join(containersRoot, cName);
      let timestamps;
      try {
        timestamps = await readdir(cPath, { withFileTypes: true });
      } catch (err) {
        if (err.code !== 'ENOENT') containerState.logger?.warn?.({ err, dir: cPath }, 'Could not read a container\'s backup folder: its backups are not listed');
        continue;
      }
      for (const ts of timestamps) {
        if (!ts.isDirectory()) continue;
        const backupPath = join(cPath, ts.name);
        const manifestPath = join(backupPath, 'manifest.json');
        let manifest = null;
        try {
          const raw = await readFile(manifestPath, 'utf8');
          manifest = JSON.parse(raw);
        } catch {
          /* Not a valid container backup dir — skip silently. */
          continue;
        }
        if (manifest?.type !== 'container') continue;

        results.push({
          name: cName,
          timestamp: ts.name,
          destinationId: destId,
          destinationLabel: label,
          path: backupPath,
          sizeBytes: typeof manifest.sizeBytes === 'number' ? manifest.sizeBytes : undefined,
          image: manifest.image ?? null,
          origin: manifest.origin,
        });
      }
    }
  }
  return results.sort((a, b) => {
    const d = a.name.localeCompare(b.name);
    return d !== 0 ? d : (b.timestamp || '').localeCompare(a.timestamp || '');
  });
}

/**
 * Set a container backup's `origin` (`manual` | `scheduled`) in its
 * manifest.json, keeping every other field; written atomically, owner-only.
 */
export async function setContainerBackupOrigin(backupPath, origin) {
  if (origin !== 'manual' && origin !== 'scheduled') {
    throw containerError('BACKUP_INVALID', `Invalid backup origin "${origin}"`);
  }
  const manifestPath = join(backupPath, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (manifest?.type !== 'container') {
    throw containerError('BACKUP_INVALID', `Not a container backup: ${backupPath}`);
  }
  manifest.origin = origin;
  await writeJsonAtomic(manifestPath, manifest, { mode: BACKUP_FILE_MODE });
}

/**
 * Resolve `(rootPath, name, timestamp)` to the absolute backup directory
 * `<root>/containers/<name>/<ts>/`. Throws BACKUP_NOT_FOUND if it does not
 * exist. Callers use this before restoring or deleting so the layout stays
 * inside containerManager.
 * @returns {Promise<string>} absolute backup directory
 */
export async function resolveContainerBackupDir(rootPath, name, timestamp) {
  const dir = pathUnder(rootPath, CONTAINERS_BACKUP_DIRNAME, name, timestamp);
  try {
    await access(dir, constants.R_OK);
  } catch {
    throw containerError('BACKUP_NOT_FOUND', `Backup not found for ${name} @ ${timestamp}`);
  }
  return dir;
}

/**
 * Remove a container's backup folder (<root>/containers/<name>) once its last backup
 * is gone. A folder that still holds a backup stays. A failure is logged, not thrown:
 * the backup itself is deleted.
 */
async function removeContainerBackupFolderIfEmpty(dir, resolvedRoots) {
  const isContainerFolder = resolvedRoots.some((r) => r && dirname(dir) === join(r, CONTAINERS_BACKUP_DIRNAME));
  if (!isContainerFolder) return;
  await rmdir(dir).catch((err) => {
    if (err.code === 'ENOTEMPTY' || err.code === 'EEXIST') return;
    containerState.logger?.warn?.({ err, dir }, 'Could not remove a container\'s empty backup folder');
  });
}

/**
 * Delete a container backup directory, and the container's backup folder with its
 * last one. Path must resolve under one of `allowedRoots`.
 */
export async function deleteContainerBackup(backupPath, allowedRoots) {
  if (!backupPath || !backupPath.startsWith('/')) {
    throw containerError('BACKUP_INVALID', 'Invalid backup path');
  }
  const roots = Array.isArray(allowedRoots) ? allowedRoots.filter((r) => r && r.startsWith('/')) : [];
  const normalized = backupPath.replace(/\/+$/, '') || backupPath;

  let resolvedBackup;
  try {
    resolvedBackup = await realpath(normalized);
  } catch (err) {
    if (err.code === 'ENOENT') throw containerError('BACKUP_NOT_FOUND', 'Backup not found');
    throw containerError('BACKUP_INVALID', 'Cannot resolve backup path', err.message);
  }
  const resolvedRoots = await Promise.all(roots.map((r) =>
    realpath(r.replace(/\/+$/, '') || r).catch(() => null /* a destination that does not resolve (unmounted) holds no backup */)));

  const underRoot = resolvedRoots.some((r) => r && (resolvedBackup === r || resolvedBackup.startsWith(`${r}/`)));
  if (!underRoot) {
    throw containerError('BACKUP_INVALID', 'Backup path is not under a configured destination');
  }
  // A single backup is always below a destination's sub-roots; never remove a
  // destination root itself or its containers/ / vms/ namespace (independent
  // of how well the caller validated the name and timestamp segments).
  const isDestinationRoot = resolvedRoots.some((r) => r && (
    resolvedBackup === r
    || resolvedBackup === join(r, CONTAINERS_BACKUP_DIRNAME)
    || resolvedBackup === join(r, VMS_BACKUP_DIRNAME)
  ));
  if (isDestinationRoot) {
    throw containerError('BACKUP_INVALID', 'Refusing to delete a backup destination root');
  }
  await rm(resolvedBackup, { recursive: true, force: true });
  await removeContainerBackupFolderIfEmpty(dirname(resolvedBackup), resolvedRoots);
}

/** Read and type-check a container backup's manifest; verify the archive is readable. */
async function readContainerBackupManifest(backupPath) {
  const archivePath = join(backupPath, 'data.tar.gz');
  let manifest;
  try {
    manifest = JSON.parse(await readFile(join(backupPath, 'manifest.json'), 'utf8'));
  } catch (err) {
    throw containerError('BACKUP_INVALID', `Backup missing manifest.json: ${backupPath}`, err.message);
  }
  if (manifest?.type !== 'container') {
    throw containerError('BACKUP_INVALID', `Not a container backup: ${backupPath}`);
  }
  try { await access(archivePath, constants.R_OK); } catch (err) {
    throw containerError('BACKUP_INVALID', `Backup missing data.tar.gz: ${backupPath}`, err.message);
  }
  return { manifest, archivePath };
}

/**
 * Extract the backup archive into a staging directory under the containers
 * root and verify it holds exactly one top-level directory (the source
 * container name). Caller owns removing stagingDir when done.
 */
async function extractArchiveToStaging(archivePath) {
  const containersRoot = getContainersPath();
  await mkdir(containersRoot, { recursive: true });

  const stagingName = `.restore-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const stagingDir = join(containersRoot, stagingName);
  // Owner-only from the start: the extracted container.json holds secrets
  // under whatever mode the archive recorded.
  await mkdir(stagingDir, { recursive: true, mode: CONTAINER_DIR_MODE });

  try {
    await untarGzipTo(archivePath, stagingDir);
  } catch (err) {
    await removeLeftoverDir(stagingDir);
    throw containerError('BACKUP_RESTORE_FAILED', 'Failed to extract backup', err.message);
  }

  let extractedTop;
  try {
    const entries = await readdir(stagingDir, { withFileTypes: true });
    const dirs = entries.filter((e) => e.isDirectory());
    if (dirs.length !== 1) {
      throw new Error(`expected exactly one top-level directory in archive, got ${dirs.length}`);
    }
    extractedTop = dirs[0].name;
  } catch (err) {
    await removeLeftoverDir(stagingDir);
    throw containerError('BACKUP_INVALID', 'Unexpected archive layout', err.message);
  }
  // The archive carries the source directory's mode, which may be wider
  // (0755); the restored one is a live container directory.
  try {
    await chmod(join(stagingDir, extractedTop), CONTAINER_DIR_MODE);
  } catch (err) {
    await removeLeftoverDir(stagingDir);
    throw containerError('BACKUP_RESTORE_FAILED', "Failed to set the restored directory's mode", err.message);
  }
  return { stagingDir, extractedTop };
}

/**
 * A backup archive is untrusted input: its `container.json` never went through
 * create/PATCH validation, yet restore persists it and later starts build an OCI
 * spec from it (device nodes, bind sources joined from mount names). Run the
 * fields that reach the host through the same validators as create/PATCH so a
 * tampered archive can't map `/dev/mem` as a `gpu` device or name a mount `..`.
 *
 * Storage `sourceId`s are checked structurally only (no `resolveMount`): a
 * restore onto a host where the referenced storage mount is gone is legitimate,
 * and `assertBindSourcesReady` reports it at start time.
 *
 * @param {unknown} config parsed `container.json` (mounts/devices replaced in place)
 */
function validateRestoredConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw containerError('BACKUP_INVALID', 'Backup container.json is not an object');
  }
  try {
    config.mounts = validateAndNormalizeMounts(config.mounts ?? [], null);
    config.devices = validateAndNormalizeDevices(config.devices);
  } catch (err) {
    throw containerError('BACKUP_INVALID', 'Backup container.json failed validation', err.message);
  }
}

/**
 * Ensure the image referenced by `config` is present in containerd (pull if
 * missing — throws IMAGE_PULL_FAILED) and best-effort refresh the persisted
 * digest to whatever containerd now holds.
 */
async function ensureImageAndDigest(name, config) {
  if (!config.image) return;
  /* A backup can hold a short ref (`nginx:1.27`); containerd stores the pull
   * under the normalized name, so look up and record that one. */
  const { ref: imageRef, local: imagePresent } = await resolveContainerImageRef(config.image);
  config.image = imageRef;
  if (!imagePresent) {
    try {
      await pullImage(imageRef);
    } catch (err) {
      if (err.code === 'CONTAINER_IMAGE_NOT_FOUND') throw err; // a localhost/ image: never pulled
      throw containerError('IMAGE_PULL_FAILED', `Failed to pull image "${imageRef}" during restore`, err.message);
    }
  }
  /* Refresh imageDigest to whatever's now in containerd (may differ from
   * the manifest's digest if the registry has moved on). */
  try {
    const digest = await getImageDigest(imageRef);
    if (digest) {
      config.imageDigest = digest;
      config.imagePulledAt = new Date().toISOString();
      await writeContainerConfig(name, config);
    }
  } catch (err) {
    /* The restore stands without it: the digest is what the update check compares. */
    containerState.logger?.warn?.({ err, container: name }, 'Could not record the image digest after a restore');
  }
}

/**
 * Create the containerd container record for a restored container. The OCI
 * spec here is a placeholder — it is rebuilt on every start
 * (`startExistingContainer`) — but `Containers.Create` requires a spec
 * field, so emit a real one for cleanliness.
 */
async function createContainerdRecord(name, config) {
  const filesDir = getContainerFilesDir(name);
  const resolvConfPath = await resolveContainerResolvConf(config.network?.interface);
  const { deviceSpecs, renderGid } = await resolveDeviceSpecs(config);
  const ociSpec = buildOCISpec(config, {}, filesDir, {
    resolvConfPath, resolveMount, deviceSpecs, renderGid,
  });

  await callUnary(getClient('containers'), 'create', {
    container: {
      id: name,
      image: config.image || '',
      runtime: { name: RUNTIME_NAME },
      spec: packAny(OCI_SPEC_TYPE_URL, ociSpec),
      snapshotter: SNAPSHOTTER,
      snapshotKey: name,
      labels: { 'wisp.managed': 'true' },
    },
  });
}

/**
 * Check a restore as `newName` — the name is free on disk and in containerd,
 * the backup's manifest reads and validates — and return its plan for
 * `restoreContainerBackup`. Quick; changes nothing.
 */
export async function planContainerBackupRestore(backupPath, newName) {
  validateContainerName(newName);
  const newNameTrim = newName.trim();

  /* Pre-flight: target name must be free both on disk and in containerd. */
  await assertContainerNameAvailable(newNameTrim);

  const { manifest, archivePath } = await readContainerBackupManifest(backupPath);
  return { newName: newNameTrim, manifest, archivePath };
}

/** Remove a restored container that could not be finished, which its container.json has already listed. */
async function removeUnfinishedRestore(name) {
  await removeLeftoverDir(getContainerDir(name));
  notifyContainerConfigWrite(name);
}

/**
 * Run a `planContainerBackupRestore` plan: restore the backup as a brand-new
 * container. Its directory is recreated from the archive; container.json is
 * rewritten with the new name and a fresh MAC; the image is pulled if
 * missing; the containerd container record is created (the snapshot is
 * prepared lazily on first start, like a normal stopped container).
 */
export async function restoreContainerBackup({ newName: newNameTrim, manifest, archivePath }) {
  /* Extract the tar into the containers root. The archive's top-level
   * entry is the *original* container name (we tarred `<name>` from
   * containersRoot). After extraction we rename the top-level directory
   * to `newName`. */
  const { stagingDir, extractedTop } = await extractArchiveToStaging(archivePath);

  const finalDir = getContainerDir(newNameTrim);
  try {
    await rename(join(stagingDir, extractedTop), finalDir);
  } catch (err) {
    await removeLeftoverDir(stagingDir);
    throw containerError('BACKUP_RESTORE_FAILED', `Failed to place the restored directory of container "${newNameTrim}"`, err.message);
  }
  await removeLeftoverDir(stagingDir);

  /* Rewrite container.json with the new name and a fresh MAC. */
  let config;
  try {
    config = await readContainerConfigFile(join(finalDir, 'container.json'), newNameTrim);
  } catch (err) {
    /* Roll back the directory placement so the user can retry cleanly. */
    await removeLeftoverDir(finalDir);
    throw containerError('BACKUP_INVALID', 'Backup container.json missing or invalid', err.message);
  }
  try {
    validateRestoredConfig(config);
  } catch (err) {
    await removeLeftoverDir(finalDir);
    throw err;
  }
  config.name = newNameTrim;
  /* A new container: its own identity, whatever the archive's config holds. */
  config.uuid = randomUUID();
  if (!config.network || typeof config.network !== 'object') config.network = { type: 'bridge' };
  config.network.mac = generateContainerMac();
  /* Drop persisted addresses — DHCP lease and SLAAC IPv6 both derive from the old MAC. */
  if (config.network.ip) delete config.network.ip;
  if (config.network.ip6) delete config.network.ip6;

  await writeContainerConfig(newNameTrim, config);

  try {
    await ensureImageAndDigest(newNameTrim, config);
  } catch (err) {
    await removeUnfinishedRestore(newNameTrim);
    throw err;
  }

  try {
    await createContainerdRecord(newNameTrim, config);
  } catch (err) {
    /* Container record creation failed — clean up the directory so the
     * user can retry with a different name. */
    await removeUnfinishedRestore(newNameTrim);
    throw containerError(
      'BACKUP_RESTORE_FAILED',
      `Failed to register restored container "${newNameTrim}" in containerd`,
      err.raw || err.message,
    );
  }

  return { name: newNameTrim, sourceName: manifest.name, image: config.image || null };
}

/**
 * Restore a container backup over the live container it was taken from
 * ("restore in place"). The target is identified by the backup's manifest
 * name, must still exist on disk, and must be stopped — the container
 * directory is swapped under whatever would be reading it otherwise.
 *
 * Identity is preserved: same name, same MAC (and therefore the same DHCP
 * lease), same containerd record (kept if present, recreated if missing —
 * the rootfs snapshot is re-prepared from the image on next start either
 * way). The archived container.json replaces the live one wholesale, so
 * config edits made after the backup was taken revert with it.
 */
export async function restoreContainerBackupInPlace(backupPath, { onProgress } = {}) {
  const emit = (step, data = {}) => {
    if (typeof onProgress === 'function') onProgress({ step, ...data });
  };

  const { manifest, archivePath } = await readContainerBackupManifest(backupPath);
  const name = manifest.name;
  validateContainerName(name);

  const finalDir = getContainerDir(name);
  try {
    await access(finalDir);
  } catch (err) {
    throw containerError(
      'CONTAINER_NOT_FOUND',
      `Container "${name}" no longer exists — restore the backup as a new container instead`,
      err.message,
    );
  }
  /* The same container comes back: it keeps the live container's identity, whatever
   * the archive's config holds. The archive's uuid never stands in: the container it
   * was taken from may since have been renamed and its name reused, so it can belong to
   * another live container. Without a readable live uuid a fresh one is given. */
  let liveUuid = null;
  try {
    const live = await readContainerConfig(name);
    if (typeof live?.uuid === 'string' && live.uuid !== '') liveUuid = live.uuid;
  } catch { /* unreadable live config: a fresh uuid below */ }

  /* Must be stopped: the directory is about to be swapped out from under
   * any running rootfs mounts, and a paused task would resume onto files
   * that no longer exist. A restart-policy restart pending from an earlier
   * crash is cancelled — it would start the container mid-swap. */
  noteIntentionalStop(name);
  const task = await getTaskState(name);
  if (task) {
    const st = task.status;
    if (st === 'STOPPED') {
      await cleanupTask(name);
    } else if (st !== 'CREATED') {
      throw containerError('CONTAINER_MUST_BE_STOPPED', `Container "${name}" must be stopped to restore in place`);
    }
  }

  emit('extracting', { percent: 10, currentFile: 'Extracting archive' });
  const { stagingDir, extractedTop } = await extractArchiveToStaging(archivePath);
  if (extractedTop !== name) {
    await removeLeftoverDir(stagingDir);
    throw containerError('BACKUP_INVALID', `Archive top-level directory "${extractedTop}" does not match container "${name}"`);
  }

  /* Validate the staged container.json before touching the live directory. */
  let config;
  try {
    config = await readContainerConfigFile(join(stagingDir, extractedTop, 'container.json'), name);
  } catch (err) {
    await removeLeftoverDir(stagingDir);
    throw containerError('BACKUP_INVALID', 'Backup container.json missing or invalid', err.message);
  }
  try {
    validateRestoredConfig(config);
  } catch (err) {
    await removeLeftoverDir(stagingDir);
    throw err;
  }
  config.name = name;
  config.uuid = liveUuid ?? randomUUID();

  /* Swap: move the live dir aside, move the staged dir in, then drop the
   * old dir. If the second rename fails the old dir is moved back. */
  emit('swapping', { percent: 60, currentFile: 'Replacing container directory' });
  const containersRoot = getContainersPath();
  const oldDir = join(containersRoot, `.replaced-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  try {
    await rename(finalDir, oldDir);
  } catch (err) {
    await removeLeftoverDir(stagingDir);
    throw containerError('BACKUP_RESTORE_FAILED', `Failed to move the current directory of container "${name}" aside`, err.message);
  }
  try {
    await rename(join(stagingDir, extractedTop), finalDir);
  } catch (err) {
    await rename(oldDir, finalDir).catch(() => {
      /* rollback failed too — oldDir still holds the pre-restore data for manual recovery */
    });
    await removeLeftoverDir(stagingDir);
    throw containerError('BACKUP_RESTORE_FAILED', `Failed to place the restored directory of container "${name}"`, err.message);
  }
  await removeLeftoverDir(oldDir);
  await removeLeftoverDir(stagingDir);

  /* Write-through so config normalization and the config-write notification
   * fire (list caches, UI refresh). */
  await writeContainerConfig(name, config);

  emit('registering', { percent: 85, currentFile: 'Ensuring image and container record' });
  /* Restored data stays in place even if these fail — the error surfaces
   * and a later start / retry can finish the job. */
  await ensureImageAndDigest(name, config);
  let recordExists = true;
  try {
    await callUnary(getClient('containers'), 'get', { id: name });
  } catch { recordExists = false; /* NOT_FOUND — recreate below */ }
  if (!recordExists) {
    try {
      await createContainerdRecord(name, config);
    } catch (err) {
      throw containerError(
        'BACKUP_RESTORE_FAILED',
        `Failed to register restored container "${name}" in containerd`,
        err.raw || err.message,
      );
    }
  }

  /* Completion is the resolved promise — no `done` progress event. */
  return { name, image: config.image || null };
}
