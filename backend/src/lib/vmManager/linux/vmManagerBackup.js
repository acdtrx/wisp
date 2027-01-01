/**
 * VM backup and restore: createBackup, listBackups, restoreBackup.
 * Disk images are streamed gzip to destination (.gz); config files stay uncompressed.
 * The cloud-init seed ISO is derived data and is not backed up: the caller
 * rebuilds it from the restored cloud-init.json (restore's populateVMDir hook).
 * A disk on a backing chain (an overlay on a shared base image, or a snapshot
 * overlay made outside Wisp, e.g. by `virsh`) is first flattened into one
 * standalone qcow2, so every backup is self-contained.
 */
import { copyFile, mkdir, writeFile, readdir, readFile, access, constants, stat, rm, rmdir, realpath, lstat, open } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createGzip, createGunzip } from 'node:zlib';
import { Transform } from 'node:stream';
import { join, basename, dirname } from 'node:path';
import { execFile as execFileCb } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';

import { connectionState, getDomainState, getDomainXML, vmError, generateMAC } from './vmManagerConnection.js';
import { wrapVmError } from '../vmManagerShared.js';
import {
  parseVMFromXML, parseDomainRaw, buildXml,
} from './vmManagerXml.js';
import { getVMBasePath, pathUnder, VMS_BACKUP_DIRNAME } from './vmManagerPaths.js';
import { resolveVM } from './vmManagerList.js';
import { isShutOff } from './libvirtConstants.js';
import { copyNvram } from './vmManagerNvram.js';
import { getHostVirtFeature } from './vmManagerHost.js';
import { translateNestedVirt } from './vmManagerNestedVirt.js';
import { assertVMNameAvailable, createOwnVMDir, removeOwnVMDir } from './vmManagerCreate.js';
import {
  getBackingChain, copyAndConvert, inspectDiskImage, makeDiskImageGroupWritable, createStallWatchdog, stallMinutes,
} from '../../storage/index.js';
import { assertRestorableDomain } from './vmManagerRestoreCheck.js';
import { writeJsonAtomic } from '../../base/index.js';

/*
 * Bounds (docs/specs/BACKUPS.md, Timeouts). A disk's data runs through an
 * in-process pipeline (read → gzip → write, and back on restore) as long as the
 * disk is big: no total cap, but the pipeline is destroyed after STREAM_STALL_MS
 * without bytes passing through. A write blocked inside the kernel (a hung
 * network mount) can't be cancelled from here; the destroy takes effect once it
 * returns. The only `cp` copies cloud-init.json, a few KB: a fixed bound.
 */
const execFile = promisify(execFileCb);
const STREAM_STALL_MS = 10 * 60_000;
const CLOUD_INIT_COPY_TIMEOUT_MS = 30_000;

/**
 * pipeline(...streams) with a bytes-through watchdog: the streams are destroyed
 * after STREAM_STALL_MS without a chunk, and the call rejects naming the stall.
 * `onBytes(n)` sees each chunk's size (progress); `code` is the stall's error code.
 */
async function watchedPipeline(streams, what, { onBytes, code = 'BACKUP_FAILED' } = {}) {
  const controller = new AbortController();
  const watchdog = createStallWatchdog({
    stallMs: STREAM_STALL_MS,
    onStall: () => controller.abort(),
  });
  const counter = new Transform({
    transform(chunk, _encoding, callback) {
      watchdog.poke();
      onBytes?.(chunk.length);
      callback(null, chunk);
    },
  });
  const [source, ...rest] = streams;
  try {
    await pipeline(source, counter, ...rest, { signal: controller.signal });
  } catch (err) {
    if (watchdog.fired) {
      throw vmError(code, `${what} made no progress for ${stallMinutes(STREAM_STALL_MS)} and was stopped`, err.message);
    }
    throw err;
  } finally {
    watchdog.stop();
  }
}

// Layout: VM backups under <root>/vms/<vmName>/<timestamp>/ (VMS_BACKUP_DIRNAME),
// beside container backups under <root>/containers/<name>/<timestamp>/.
const CONTAINERS_BACKUP_DIRNAME = 'containers';

// A backup holds the guest's disks (and with them whatever secrets the guest
// keeps) plus cloud-init.json's password hash, so it is owner-only: the
// timestamp directory 0700 — which also covers the flatten scratch file
// qemu-img creates at its own mode — and every file 0600, set at creation.
// VARS.fd arrives 0600 from wisp-nvram (cp -p of libvirt's 0600 file) and
// cloud-init.json keeps its source's 0600. On a filesystem without Unix modes
// (CIFS, vfat) the mount options decide instead.
const BACKUP_DIR_MODE = 0o700;
const BACKUP_FILE_MODE = 0o600;

function backupTimestamp() {
  return new Date().toISOString().replace(/:/g, '-').replace(/\..+/, '');
}

async function copyWithProgress(srcPath, dstPath, onProgress) {
  try {
    await execFile('cp', ['--reflink=auto', srcPath, dstPath], { timeout: CLOUD_INIT_COPY_TIMEOUT_MS });
  } catch (err) {
    if (err.killed) throw vmError('BACKUP_FAILED', `Copying ${basename(srcPath)} did not finish within ${CLOUD_INIT_COPY_TIMEOUT_MS / 1000} s`, err.message);
    /* cp unusable here — fall back to a plain copy */
    await copyFile(srcPath, dstPath);
  }
  if (typeof onProgress === 'function') onProgress();
}

/**
 * Stream source file through gzip to destination. Uses pipeline; reports progress if totalBytes and onProgress provided —
 * once per integer percent change (≤ 101 calls), not per chunk.
 */
async function streamWithGzip(sourcePath, destPath, { totalBytes, onProgress } = {}) {
  const readStream = createReadStream(sourcePath);
  const gzip = createGzip();
  const writeStream = createWriteStream(destPath, { mode: BACKUP_FILE_MODE });
  const reports = typeof onProgress === 'function' && totalBytes != null && totalBytes > 0;
  let readBytes = 0;
  let lastPct = -1;
  await watchedPipeline([readStream, gzip, writeStream], `Backing up ${basename(sourcePath)}`, {
    onBytes: (n) => {
      if (!reports) return;
      readBytes += n;
      const pct = Math.min(100, Math.round((readBytes / totalBytes) * 100));
      if (pct !== lastPct) {
        lastPct = pct;
        onProgress(pct);
      }
    },
  });
}

/** Strip trailing slashes for stable prefix matching (root stays "/"). */
function normalizeBasePath(p) {
  if (p == null || typeof p !== 'string') return p;
  const s = p.replace(/\/+$/, '');
  return s === '' ? '/' : s;
}

/** If path equals oldBase or lies under oldBase/, rewrite to newBase. */
function rewriteVmBasePrefix(pathStr, oldBase, newBase) {
  if (typeof pathStr !== 'string' || !pathStr) return pathStr;
  const o = normalizeBasePath(oldBase);
  const n = normalizeBasePath(newBase);
  if (!o || !n || o === n) return pathStr;
  if (pathStr === o) return n;
  if (pathStr.startsWith(o + '/')) return n + pathStr.slice(o.length);
  return pathStr;
}

/**
 * Rewrite all domain XML paths under the backed-up VM directory to the new VM directory.
 * @param {object} dom - parsed domain object (mutated)
 * @param {string} oldBase - absolute path prefix at backup time
 * @param {string} newBase - absolute path prefix for the restored VM
 */
function applyVmBasePrefixToDomain(dom, oldBase, newBase) {
  if (!dom || !oldBase || !newBase) return;
  const o = normalizeBasePath(oldBase);
  const n = normalizeBasePath(newBase);
  if (!o || !n || o === n) return;

  const disks = dom.devices?.disk;
  const diskList = Array.isArray(disks) ? disks : disks ? [disks] : [];
  for (const d of diskList) {
    const src = d.source;
    if (!src || typeof src !== 'object') continue;
    for (const key of ['@_file', '@_dev', '@_volume']) {
      if (src[key] != null && typeof src[key] === 'string') {
        src[key] = rewriteVmBasePrefix(src[key], o, n);
      }
    }
  }

  if (dom.os?.nvram != null) {
    const nv = dom.os.nvram;
    if (typeof nv === 'string') {
      dom.os.nvram = rewriteVmBasePrefix(nv, o, n);
    } else if (typeof nv === 'object' && nv['#text'] != null) {
      nv['#text'] = rewriteVmBasePrefix(String(nv['#text']), o, n);
    }
  }

  const loader = dom.os?.loader;
  if (loader && typeof loader === 'object' && loader['#text'] != null) {
    const t = String(loader['#text']);
    const rewritten = rewriteVmBasePrefix(t, o, n);
    if (rewritten !== t) loader['#text'] = rewritten;
  }
}

/**
 * The backed-up VM directory as the domain XML may spell it: the manifest's
 * `vmBasePath` (realpath'd at backup time) and the configured path under the
 * backed-up name (what the XML holds when `vmsPath` runs through a symlink —
 * the two differ there, and a path only one of them matches would otherwise
 * keep pointing at the old VM's directory).
 * @param {{ vmName: string, vmBasePath: string }} manifest
 * @returns {string[]}
 */
function resolveOldVmBasePaths(manifest) {
  return [...new Set([normalizeBasePath(manifest.vmBasePath), normalizeBasePath(getVMBasePath(manifest.vmName))])];
}

/**
 * Create a point-in-time backup of a VM to destinationPath. VM must be stopped.
 * @param {string} vmName
 * @param {string} destinationPath - Absolute path (local or pre-mounted SMB)
 * @param {{ onProgress?: (event: { step: string, percent?: number, currentFile?: string }) => void,
 *           origin?: 'manual' | 'scheduled' }} options
 * @returns { Promise<{ path: string, timestamp: string }> }
 */
export async function createBackup(vmName, destinationPath, { onProgress, origin = 'manual' } = {}) {
  if (!connectionState.connectIface) throw vmError('NO_CONNECTION', 'Not connected to libvirt');

  if (!destinationPath || typeof destinationPath !== 'string' || !destinationPath.startsWith('/')) {
    throw vmError('BACKUP_DEST_NOT_FOUND', 'Invalid backup destination path');
  }
  try {
    await access(destinationPath, constants.R_OK | constants.W_OK);
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw vmError('BACKUP_DEST_NOT_FOUND', `Backup destination not found: ${destinationPath}`, err.message);
    }
    throw vmError('BACKUP_DEST_NOT_WRITABLE', `Backup destination not writable: ${destinationPath}`, err.message);
  }

  const path = await resolveVM(vmName);
  const state = await getDomainState(path);
  if (!isShutOff(state.code)) {
    throw vmError('VM_MUST_BE_OFFLINE', `VM "${vmName}" must be stopped to create a backup`);
  }

  const xml = await getDomainXML(path);
  const config = parseVMFromXML(xml);
  if (!config) throw vmError('PARSE_ERROR', `Failed to parse XML for VM "${vmName}"`);

  let nvramPath = null;
  const parsed = parseDomainRaw(xml);
  const nvramNode = parsed?.domain?.os?.nvram;
  if (nvramNode && typeof nvramNode === 'object' && nvramNode['#text']) {
    nvramPath = nvramNode['#text'].trim();
  } else if (nvramNode && typeof nvramNode === 'string') {
    nvramPath = nvramNode.trim();
  }
  if (!nvramPath) {
    const os = parsed?.domain?.os;
    const loaderNode = os?.loader;
    const pflashLoader = typeof loaderNode === 'object' && loaderNode['@_type'] === 'pflash';
    const nvramInXml = os?.nvram != null;
    if (pflashLoader || nvramInXml) {
      nvramPath = join(getVMBasePath(vmName), 'VARS.fd');
    }
  }

  const timestamp = backupTimestamp();
  // Layout: <dest>/vms/<vmName>/<timestamp>/ (see VMS_BACKUP_DIRNAME).
  const vmBackupsDir = pathUnder(destinationPath, VMS_BACKUP_DIRNAME, vmName);
  await mkdir(vmBackupsDir, { recursive: true });
  const backupDir = pathUnder(vmBackupsDir, timestamp);
  // Non-recursive so this run provably owns the directory: the failure
  // cleanup below removes it, and must never remove a backup another run wrote.
  try {
    await mkdir(backupDir, BACKUP_DIR_MODE);
  } catch (err) {
    if (err.code === 'EEXIST') {
      throw vmError('BACKUP_EXISTS', `A backup of "${vmName}" named ${timestamp} already exists at this destination — retry in a moment`);
    }
    throw err;
  }

  try {
    return await writeBackupContents({ vmName, xml, config, nvramPath, backupDir, timestamp, origin, onProgress });
  } catch (err) {
    // A partial directory has no manifest.json, so listBackups already skips
    // it; removing it also frees the space. If removal fails too (destination
    // gone mid-backup), the original error is what the caller needs.
    await rm(backupDir, { recursive: true, force: true }).catch((rmErr) => {
      connectionState.logger?.warn?.({ err: rmErr.message, backupDir }, '[vmManager] Failed to remove partial backup directory');
    });
    throw err;
  }
}

/**
 * What each disk slot backs up as. A disk whose image has a backing chain is
 * flattened (the full chain merged into one standalone qcow2) and saved under
 * the chain base's file name — the slot's own disk, e.g. `disk0.qcow2` rather
 * than a snapshot's `disk0.<snapshot>` overlay. Every other disk is
 * copied as-is under its own name.
 * @returns {Promise<Array<{ slot: string, source: string, format: string, flatten: boolean, fileName: string, basePath: string }>>}
 */
async function planDiskBackups(disks) {
  const plans = [];
  for (const disk of disks) {
    // The domain's <driver type> is the image format libvirt opens it as (no
    // driver type means raw to libvirt too); never let qemu-img probe it.
    const format = disk.driverType || 'raw';
    const chain = await getBackingChain(disk.source, { format });
    const flatten = chain.length > 1;
    const basePath = flatten ? chain[chain.length - 1].filename : disk.source;
    plans.push({ slot: disk.slot, source: disk.source, format, flatten, fileName: basename(basePath), basePath });
  }
  // Each disk lands at <backupDir>/<fileName>.gz; two slots resolving to one
  // name (two overlays on one base image) would overwrite each other.
  const seen = new Set();
  for (const p of plans) {
    if (seen.has(p.fileName)) {
      throw vmError('CONFIG_ERROR', `Two disks would be backed up as the same file "${p.fileName}" — the backup can't hold both`);
    }
    seen.add(p.fileName);
  }
  return plans;
}

/**
 * The domain XML as it must be restored when some disks were flattened: each
 * such disk points at its standalone file (the chain base's path, so restore's
 * VM-directory path rewrite applies as for any disk) as a qcow2 file, with no
 * `<backingStore>` — the backed-up image has none.
 */
function domainXmlWithFlattenedDisks(xml, flattenedPlans) {
  const parsed = parseDomainRaw(xml);
  const bySlot = new Map(flattenedPlans.map((p) => [p.slot, p]));
  for (const d of parsed?.domain?.devices?.disk || []) {
    if ((d['@_device'] || 'disk') !== 'disk') continue;
    const plan = bySlot.get(d.target?.['@_dev']);
    if (!plan) continue;
    const source = d.source && typeof d.source === 'object' ? d.source : {};
    delete source['@_dev'];
    delete source['@_volume'];
    delete source['@_pool'];
    source['@_file'] = plan.basePath;
    d.source = source;
    d['@_type'] = 'file';
    d.driver = { ...(d.driver && typeof d.driver === 'object' ? d.driver : { '@_name': 'qemu' }), '@_type': 'qcow2' };
    delete d.backingStore;
  }
  try {
    return buildXml(parsed);
  } catch (err) {
    throw vmError('CONFIG_ERROR', 'Failed to build the backup domain XML', err.message);
  }
}

/**
 * Write every backup file into the (empty, caller-owned) backupDir;
 * manifest.json goes last and is what marks the backup complete.
 * Completion is the resolved promise — no `done` progress event.
 */
async function writeBackupContents({ vmName, xml, config, nvramPath, backupDir, timestamp, origin, onProgress }) {
  const emit = (step, data = {}) => {
    if (typeof onProgress === 'function') onProgress({ step, ...data });
  };

  const disks = (config.disks || []).filter((d) => d.device === 'disk' && d.source);
  const diskPlans = await planDiskBackups(disks);
  const totalItems = disks.length + (nvramPath ? 1 : 0) + 2; // +2 for domain.xml and cloud-init.json
  let done = 0;

  emit('domain', { percent: 0, currentFile: 'Saving domain.xml' });
  // A flattened disk is restored as its standalone file, so the saved XML
  // names that file instead of the overlay (restore reads disk names from it).
  const flattened = diskPlans.filter((p) => p.flatten);
  const backupXml = flattened.length > 0 ? domainXmlWithFlattenedDisks(xml, flattened) : xml;
  await writeFile(join(backupDir, 'domain.xml'), backupXml, { mode: BACKUP_FILE_MODE });
  done += 1;
  emit('domain', { percent: Math.round((done / totalItems) * 100), currentFile: 'Saving domain.xml' });

  for (const plan of diskPlans) {
    const { fileName } = plan;
    const basePercent = (done / totalItems) * 100;
    const rangePercent = (1 / totalItems) * 100;
    // Once per integer change of the job's percent, whatever the source's tick rate.
    let lastOverall = -1;
    const report = (subPercent, currentFile) => {
      const overall = Math.round(basePercent + (subPercent / 100) * rangePercent);
      if (overall === lastOverall) return;
      lastOverall = overall;
      emit('disk', { percent: overall, currentFile });
    };
    const destGz = join(backupDir, fileName + '.gz');

    if (plan.flatten) {
      // qemu-img can't write qcow2 to a pipe: flatten into a scratch file inside
      // this run's backupDir (removed below; createBackup's failure cleanup
      // removes it with the directory), then gzip that. Flatten owns the first
      // half of this disk's progress range, compression the second.
      const flatPath = join(backupDir, `${fileName}.flatten`);
      report(0, `Flattening ${fileName}`);
      await copyAndConvert(plan.source, flatPath, (pct) => report(pct / 2, `Flattening ${fileName}`), { srcFormat: plan.format });
      await streamWithGzip(flatPath, destGz, {
        totalBytes: (await stat(flatPath)).size,
        onProgress: (pct) => report(50 + pct / 2, `Copying ${fileName}`),
      });
      await rm(flatPath);
    } else {
      report(0, `Copying ${fileName}`);
      let totalBytes;
      try {
        const st = await stat(plan.source);
        totalBytes = st.size;
      } catch {
        /* stat failed — progress bar works without total */
        totalBytes = null;
      }
      await streamWithGzip(plan.source, destGz, {
        totalBytes,
        onProgress: (pct) => report(pct, `Copying ${fileName}`),
      });
    }
    done += 1;
    emit('disk', { percent: Math.round((done / totalItems) * 100), currentFile: fileName });
  }

  const vmBase = getVMBasePath(vmName);
  if (nvramPath) {
    emit('nvram', { percent: Math.round((done / totalItems) * 100), currentFile: 'Copying NVRAM' });
    // allowMissing skips a legitimately-absent NVRAM (XML declared, disk empty); other failures surface.
    await copyNvram(nvramPath, join(backupDir, 'VARS.fd'), { allowMissing: true });
    done += 1;
    emit('nvram', { percent: Math.round((done / totalItems) * 100), currentFile: 'NVRAM' });
  }

  // cloud-init.json only: the seed ISO is rebuilt from it on restore. (The ISO
  // also can't be read reliably — libvirt chowns the read-only CD-ROM image to
  // its qemu user on VM start and never restores read-only images on stop, and
  // the ISO is 0600.) Absent means the VM never had cloud-init; any other
  // failure fails the backup. Both copy paths keep the source's 0600 mode.
  emit('cloudinit', { percent: Math.round((done / totalItems) * 100), currentFile: 'Copying cloud-init' });
  try {
    await copyWithProgress(join(vmBase, 'cloud-init.json'), join(backupDir, 'cloud-init.json'), () => {});
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  done += 1;
  emit('cloudinit', { percent: Math.round((done / totalItems) * 100), currentFile: 'Cloud-init' });

  emit('manifest', { percent: Math.round((done / totalItems) * 100), currentFile: 'Finalizing backup' });
  let totalBytes = 0;
  try {
    const entries = await readdir(backupDir, { withFileTypes: true });
    for (const e of entries) {
      if (e.isFile()) {
        const s = await stat(join(backupDir, e.name));
        totalBytes += s.size;
      }
    }
  } catch {
    /* manifest size is best-effort if directory walk fails */
  }

  let vmBasePathForManifest = vmBase;
  try {
    vmBasePathForManifest = await realpath(vmBase);
  } catch {
    /* VM directory not resolvable — use configured path string */
  }

  const manifest = {
    vmName,
    timestamp,
    origin: origin === 'scheduled' ? 'scheduled' : 'manual',
    vmBasePath: vmBasePathForManifest,
    disks: diskPlans.map((p) => ({ slot: p.slot, file: p.fileName })),
    sizeBytes: totalBytes,
  };
  await writeJsonAtomic(join(backupDir, 'manifest.json'), manifest, { mode: BACKUP_FILE_MODE });
  emit('manifest', { percent: 100, currentFile: 'Backup complete' });
  return { path: backupDir, timestamp };
}

/**
 * List backups from one or more destination roots (`<root>/vms/<vmName>/<timestamp>/`).
 * Optionally filter by vmName.
 *
 * @param {Array<{ id: string, path: string, label: string }>} destinations - Caller-supplied roots; `id` is opaque (the route layer maps it to/from the API's `destinationId`).
 * @param {string} [vmName] - If set, only return backups for this VM
 * @returns { Promise<Array<{ vmName: string, timestamp: string, destinationId: string, destinationLabel: string, path: string, sizeBytes?: number }>> } - `path` is internal; routes drop it before serializing.
 */
export async function listBackups(destinations, vmName = null) {
  const results = [];
  const list = Array.isArray(destinations) ? destinations : [];

  /** Read one VM's backup directory, push valid backup entries. */
  async function scanVmDir({ vmDirPath, name, destId, label }) {
    let timestamps;
    try {
      timestamps = await readdir(vmDirPath, { withFileTypes: true });
    } catch (err) {
      if (err.code !== 'ENOENT') connectionState.logger?.warn?.({ err: err.message, dir: vmDirPath }, '[vmManager] Could not read a VM\'s backup folder: its backups are not listed');
      return;
    }
    for (const tsEnt of timestamps) {
      if (!tsEnt.isDirectory()) continue;
      const backupPath = join(vmDirPath, tsEnt.name);
      let manifest;
      try {
        manifest = await readBackupManifest(backupPath);
      } catch {
        /* no readable manifest.json — incomplete (or foreign) dir, not a backup */
        continue;
      }
      const { sizeBytes, origin } = manifest;
      results.push({
        vmName: name,
        timestamp: tsEnt.name,
        destinationId: destId,
        destinationLabel: label,
        path: backupPath,
        sizeBytes,
        origin,
      });
    }
  }

  for (const dest of list) {
    const basePath = dest && typeof dest.path === 'string' ? dest.path : null;
    const label = dest && typeof dest.label === 'string' ? dest.label : 'Backup';
    const destId = dest && typeof dest.id === 'string' ? dest.id : null;
    if (!basePath || !basePath.startsWith('/') || !destId) continue;

    const vmsRoot = join(basePath, VMS_BACKUP_DIRNAME);
    let vmDirs;
    try {
      vmDirs = await readdir(vmsRoot, { withFileTypes: true });
    } catch {
      continue; /* vms/ subdir absent (nothing backed up yet) or destination unreadable */
    }
    for (const dirent of vmDirs) {
      if (!dirent.isDirectory()) continue;
      const name = dirent.name;
      if (vmName != null && vmName !== '' && name !== vmName) continue;
      await scanVmDir({ vmDirPath: join(vmsRoot, name), name, destId, label });
    }
  }
  return results.sort((a, b) => {
    const d = (a.vmName || '').localeCompare(b.vmName || '');
    return d !== 0 ? d : (b.timestamp || '').localeCompare(a.timestamp || '');
  });
}

/**
 * The absolute directory of one backup, `<root>/vms/<name>/<timestamp>/`, for a
 * caller that knows its parts: the layout stays inside vmManager. Throws
 * BACKUP_NOT_FOUND when it is not there.
 * @param {string} rootPath - the backup destination's root
 * @param {string} vmName
 * @param {string} timestamp
 * @returns {Promise<string>}
 */
export async function resolveVmBackupDir(rootPath, vmName, timestamp) {
  const dir = pathUnder(rootPath, VMS_BACKUP_DIRNAME, vmName, timestamp);
  try {
    await access(dir, constants.R_OK);
  } catch {
    throw vmError('BACKUP_NOT_FOUND', `Backup not found for ${vmName} @ ${timestamp}`);
  }
  return dir;
}

/**
 * Remove a VM's backup folder (<root>/vms/<vmName>) once its last backup is gone.
 * A folder that still holds a backup stays. A failure is logged, not thrown: the
 * backup itself is deleted.
 */
async function removeVmBackupFolderIfEmpty(dir, resolvedRoots) {
  const isVmFolder = resolvedRoots.some((root) => root && dirname(dir) === join(root, VMS_BACKUP_DIRNAME));
  if (!isVmFolder) return;
  await rmdir(dir).catch((err) => {
    if (err.code === 'ENOTEMPTY' || err.code === 'EEXIST') return;
    connectionState.logger?.warn?.({ err: err.message, dir }, '[vmManager] Could not remove a VM\'s empty backup folder');
  });
}

/**
 * Delete a backup directory, and the VM's backup folder with its last one. Path must
 * be under one of the allowed roots.
 * @param {string} backupPath - Full path to the backup directory (<root>/vms/<vmName>/<timestamp>)
 * @param {string[]} allowedRoots - Allowed destination roots (same as used for listing)
 */
export async function deleteBackup(backupPath, allowedRoots) {
  if (!backupPath || typeof backupPath !== 'string' || !backupPath.startsWith('/')) {
    throw vmError('BACKUP_INVALID', 'Invalid backup path');
  }
  const roots = Array.isArray(allowedRoots) ? allowedRoots.filter((r) => r && typeof r === 'string' && r.startsWith('/')) : [];
  const normalized = backupPath.replace(/\/+$/, '') || backupPath;
  let resolvedBackup;
  try {
    resolvedBackup = await realpath(normalized);
  } catch (err) {
    if (err.code === 'ENOENT') throw vmError('BACKUP_NOT_FOUND', 'Backup not found');
    throw vmError('BACKUP_INVALID', 'Cannot resolve backup path', err.message);
  }
  const resolvedRoots = await Promise.all(
    roots.map((r) =>
      realpath((r || '').replace(/\/+$/, '') || r).catch(() => {
        /* root path missing or not resolvable — exclude from prefix check */
        return null;
      })
    )
  );
  const underRoot = resolvedRoots.some(
    (resolvedRoot) => resolvedRoot && (resolvedBackup === resolvedRoot || resolvedBackup.startsWith(resolvedRoot + '/'))
  );
  if (!underRoot) {
    throw vmError('BACKUP_INVALID', 'Backup path is not under a configured destination');
  }
  // A single backup is always below a destination's sub-roots; never remove a
  // destination root itself or its vms/ / containers/ namespace (independent
  // of how well the caller validated the name and timestamp segments).
  const isDestinationRoot = resolvedRoots.some((resolvedRoot) => resolvedRoot && (
    resolvedBackup === resolvedRoot
    || resolvedBackup === join(resolvedRoot, VMS_BACKUP_DIRNAME)
    || resolvedBackup === join(resolvedRoot, CONTAINERS_BACKUP_DIRNAME)
  ));
  if (isDestinationRoot) {
    throw vmError('BACKUP_INVALID', 'Refusing to delete a backup destination root');
  }
  try {
    await access(resolvedBackup, constants.R_OK | constants.W_OK);
  } catch (err) {
    if (err.code === 'ENOENT') throw vmError('BACKUP_NOT_FOUND', 'Backup not found');
    throw vmError('BACKUP_INVALID', 'Cannot access backup path', err.message);
  }
  await rm(resolvedBackup, { recursive: true, force: true });
  await removeVmBackupFolderIfEmpty(dirname(resolvedBackup), resolvedRoots);
}

/**
 * Parse a backup's manifest.json. createBackup writes it last, so its presence
 * is what makes a directory a complete backup — listing and restore both
 * require it.
 */
async function readBackupManifest(backupPath) {
  const manifest = JSON.parse(await readFile(join(backupPath, 'manifest.json'), 'utf8'));
  if (!manifest || typeof manifest !== 'object') throw new Error('manifest.json is not an object');
  return manifest;
}

/**
 * Set a backup's `origin` (`manual` | `scheduled`) in its manifest.json,
 * keeping every other field. Staged and renamed into place: the manifest is
 * what makes the directory a backup, so it is never left half-written.
 */
export async function setVMBackupOrigin(backupPath, origin) {
  if (origin !== 'manual' && origin !== 'scheduled') {
    throw vmError('BACKUP_INVALID', `Invalid backup origin "${origin}"`);
  }
  const manifestPath = join(backupPath, 'manifest.json');
  const manifest = await readBackupManifest(backupPath);
  manifest.origin = origin;
  await writeJsonAtomic(manifestPath, manifest, { mode: BACKUP_FILE_MODE });
}

/**
 * Read a backup's manifest.json and domain.xml, the one check that the backup
 * is one this Wisp restores: both readable, the manifest naming the VM and its
 * directory, the definition carrying a profile. A backup made by an older Wisp
 * misses one of them and is BACKUP_INVALID: no code reads an older shape. A
 * manifest that was damaged misses the same fields, so the refusal names both.
 * @returns {Promise<{ xml: string, manifest: object, config: object }>}
 */
async function readBackupDomain(backupPath) {
  let manifest;
  try {
    manifest = await readBackupManifest(backupPath);
  } catch (err) {
    throw vmError('BACKUP_INVALID', `Backup is incomplete (no valid manifest.json): ${backupPath}`, err.message);
  }
  let xml;
  try {
    xml = await readFile(join(backupPath, 'domain.xml'), 'utf8');
  } catch (err) {
    throw vmError('BACKUP_INVALID', `Backup missing domain.xml: ${backupPath}`, err.message);
  }
  const config = parseVMFromXML(xml);
  if (!config) throw vmError('PARSE_ERROR', 'Failed to parse backup domain.xml');
  /* Every VM Wisp defines has a profile; a backup that holds none is refused, not
   * given one (docs/specs/BACKUPS.md, What a backup is). */
  if (!config.profile) {
    throw vmError('BACKUP_INVALID', 'This backup was made by an older Wisp (before VM profiles) and can\'t be restored: back the VM up again');
  }
  const named = typeof manifest.vmName === 'string' && manifest.vmName
    && typeof manifest.vmBasePath === 'string' && manifest.vmBasePath;
  if (!named) {
    throw vmError('BACKUP_INVALID', 'This backup\'s manifest.json does not name its VM and the VM\'s directory, so it can\'t be restored: it is damaged, or an older Wisp made it');
  }
  return { xml, manifest, config };
}

/** Files restore creates in the new VM directory besides the disks. */
const RESERVED_VM_DIR_FILES = new Set(['VARS.fd', 'cloud-init.json', 'cloud-init.iso']);

/**
 * Where each backed-up disk lands: `<newBase>/<file name of its source>`, the
 * name the backup stored it under. A name that is not a plain, unique file
 * name — or that collides with a file restore writes itself — is
 * BACKUP_INVALID.
 * @returns {Array<{ logicalName: string, oldPath: string, newPath: string, format: string }>}
 */
function planRestoredDisks(config, newBase) {
  const disks = (config.disks || []).filter((d) => d.device === 'disk' && d.source);
  const seen = new Set();
  return disks.map((disk) => {
    const logicalName = basename(disk.source);
    if (!logicalName || logicalName === '.' || logicalName === '..' || RESERVED_VM_DIR_FILES.has(logicalName)) {
      throw vmError('BACKUP_INVALID', `Backup disk ${disk.slot || '?'} has an unusable file name "${logicalName}"`);
    }
    if (seen.has(logicalName)) {
      throw vmError('BACKUP_INVALID', `Two backup disks share the file name "${logicalName}"`);
    }
    seen.add(logicalName);
    // No <driver type> means raw to libvirt; the copy is read the same way.
    return { logicalName, oldPath: disk.source, newPath: join(newBase, logicalName), format: disk.driverType || 'raw' };
  });
}

/**
 * Rewrite every path in the parsed domain that referenced the backed-up VM
 * directory (prefix rewrite, see resolveOldVmBasePaths) plus any disk that
 * lived outside it (e.g. image library), which the per-disk mapping covers.
 */
function rewriteRestoredDomainPaths(dom, { manifest, diskMapping, newBase }) {
  for (const oldBase of resolveOldVmBasePaths(manifest)) {
    applyVmBasePrefixToDomain(dom, oldBase, newBase);
  }

  const diskList = Array.isArray(dom.devices?.disk) ? dom.devices.disk : dom.devices?.disk ? [dom.devices.disk] : [];
  for (const d of diskList) {
    const src = d.source;
    if (!src || typeof src !== 'object') continue;
    for (const { oldPath, newPath } of diskMapping) {
      if (src['@_file'] === oldPath) src['@_file'] = newPath;
      if (src['@_dev'] === oldPath) src['@_dev'] = newPath;
      if (src['@_volume'] === oldPath) src['@_volume'] = newPath;
    }
  }
}

/**
 * The domain XML to define for the restored VM: new name, UUID and MACs, paths
 * moved to the new VM directory, nested virtualization named as this host's processor
 * does when the backup is from another maker's — then checked as untrusted input
 * (assertRestorableDomain) before anything is written.
 */
async function restoredDomainXml(xml, { newVmName, manifest, diskPlan, newBase, isExternalSourceAllowed }) {
  const parsed = parseDomainRaw(xml);
  const dom = parsed?.domain;
  if (!dom) throw vmError('PARSE_ERROR', 'Failed to parse backup domain XML');

  dom.name = newVmName;
  dom.uuid = randomUUID();

  rewriteRestoredDomainPaths(dom, { manifest, diskMapping: diskPlan, newBase });

  const ifaces = dom.devices?.interface;
  if (Array.isArray(ifaces)) {
    for (const iface of ifaces) {
      if (iface.mac) iface.mac['@_address'] = generateMAC();
    }
  } else if (ifaces && ifaces.mac) {
    ifaces.mac['@_address'] = generateMAC();
  }

  translateNestedVirt(dom, await getHostVirtFeature());

  await assertRestorableDomain(dom, { vmDir: newBase, isExternalSourceAllowed });

  try {
    return buildXml(parsed);
  } catch (err) {
    throw vmError('CONFIG_ERROR', 'Failed to build restored domain XML', err.message);
  }
}

/**
 * Open a backup payload file without following a symlink; null when absent.
 * Anything but a regular file — a symlink planted in the backup, a FIFO, a
 * directory — is BACKUP_INVALID: copying through a symlink would copy a host
 * file into the new VM. The copy then reads this handle, so what was checked
 * is what is copied.
 */
async function openPayloadFile(path) {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    if (err.code === 'ELOOP') throw vmError('BACKUP_INVALID', `Backup file ${basename(path)} is a symlink`);
    throw vmError('BACKUP_INVALID', `Backup file ${basename(path)} can't be read`, err.message);
  }
  const st = await handle.stat();
  if (!st.isFile()) {
    await handle.close().catch(() => { /* read-only handle; nothing to flush */ });
    throw vmError('BACKUP_INVALID', `Backup file ${basename(path)} is not a regular file`);
  }
  return handle;
}

/**
 * Open every payload file a restore copies — each disk (`<file>.gz`) and
 * cloud-init.json (optional) — and check VARS.fd (optional; copied by path
 * through the wisp-nvram helper) is a regular file. Runs before the VM
 * directory exists. The caller closes the returned handles.
 */
async function openBackupPayload(backupPath, diskPlan) {
  const handles = [];
  const close = async () => {
    for (const h of handles) await h.close().catch(() => { /* read-only handle; nothing to flush */ });
  };
  try {
    const disks = [];
    for (const plan of diskPlan) {
      const handle = await openPayloadFile(join(backupPath, `${plan.logicalName}.gz`));
      if (!handle) throw vmError('BACKUP_INVALID', `Backup missing disk file: ${plan.logicalName}.gz`);
      handles.push(handle);
      disks.push({ ...plan, handle });
    }
    const cloudInitJson = await openPayloadFile(join(backupPath, 'cloud-init.json'));
    if (cloudInitJson) handles.push(cloudInitJson);
    let varsSt = null;
    try {
      varsSt = await lstat(join(backupPath, 'VARS.fd'));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    if (varsSt && !varsSt.isFile()) throw vmError('BACKUP_INVALID', 'Backup file VARS.fd is not a regular file');
    return { disks, cloudInitJson, close };
  } catch (err) {
    await close();
    throw err;
  }
}

/** Stream an open payload file to a new file (`wx`: never over an existing one).
 *  `onBytes(n)` sees each chunk read from the payload file, before it is unpacked. */
async function copyPayloadFile(handle, destPath, { gunzip = false, mode, onBytes } = {}) {
  const read = handle.createReadStream({ start: 0, autoClose: false });
  const write = createWriteStream(destPath, { flags: 'wx', ...(mode != null ? { mode } : {}) });
  await watchedPipeline(gunzip ? [read, createGunzip(), write] : [read, write], `Restoring ${basename(destPath)}`, {
    code: 'BACKUP_RESTORE_FAILED',
    onBytes,
  });
}

/**
 * Copy a backup's payload (disks, NVRAM, cloud-init.json) into destBase. Each
 * restored disk is then checked like any image Wisp did not create
 * (inspectDiskImage, read as its <driver type>): a backup's qcow2 naming a
 * backing file or external data file would hand a host file to the guest.
 * `onProgress` gets the share of the disks' stored bytes read so far, once per
 * percent: the disks are all but the whole of a backup.
 */
async function copyBackupPayload(backupPath, payload, destBase, onProgress) {
  const sizes = await Promise.all(payload.disks.map(async (disk) => (await disk.handle.stat()).size));
  const totalBytes = sizes.reduce((sum, size) => sum + size, 0);
  let readBytes = 0;
  let lastPercent = -1;
  const countFor = (disk) => (n) => {
    readBytes += n;
    const percent = Math.min(100, Math.round((readBytes / totalBytes) * 100));
    if (percent === lastPercent) return;
    lastPercent = percent;
    onProgress({ step: 'disk', percent, currentFile: `Restoring ${disk.logicalName}` });
  };
  for (const disk of payload.disks) {
    try {
      await copyPayloadFile(disk.handle, disk.newPath, {
        gunzip: true,
        mode: 0o600, // the guest's data: nobody else's while it is copied
        onBytes: typeof onProgress === 'function' && totalBytes > 0 ? countFor(disk) : undefined,
      });
    } catch (err) {
      throw vmError('BACKUP_INVALID', `Backup file ${disk.logicalName}.gz could not be copied`, err.message);
    }
    try {
      await inspectDiskImage(disk.newPath, { format: disk.format });
    } catch (err) {
      throw wrapVmError('BACKUP_INVALID', `Backup disk ${disk.logicalName} can't be restored`, err);
    }
    await makeDiskImageGroupWritable(disk.newPath);
  }

  // allowMissing: a BIOS VM has no NVRAM, nor a UEFI one never started; permission/IO failures surface.
  await copyNvram(join(backupPath, 'VARS.fd'), join(destBase, 'VARS.fd'), { allowMissing: true });

  // cloud-init.json carries the password hash and lands in the group-readable
  // per-VM dir, so it is created 0600 like the live write path's (whatever mode
  // the backup's copy has). Optional — absent when the VM had no cloud-init —
  // but once present a failed copy fails the restore. The seed ISO is rebuilt
  // from this JSON by the caller's populateVMDir.
  if (payload.cloudInitJson) {
    await copyPayloadFile(payload.cloudInitJson, join(destBase, 'cloud-init.json'), { mode: 0o600 });
  }
}

/**
 * Check a restore as `newVmName` and return its plan for `restoreBackup`: the
 * name is free, the backup's domain XML passes assertRestorableDomain, and its
 * payload files are opened (regular files only, never through a symlink). It
 * copies nothing. The plan holds the payload files open until `restoreBackup`
 * closes them, so a caller runs it right before the restore.
 * @param {string} backupPath - the backup's directory (<root>/vms/<vmName>/<timestamp>)
 * @param {string} newVmName
 * @param {{ isExternalSourceAllowed?: (absPath: string) => Promise<boolean> }} [opts]
 *   isExternalSourceAllowed: whether a CD-ROM may keep a source outside the new
 *   VM directory (the caller's policy, e.g. its image library); without it, none may.
 */
export async function planBackupRestore(backupPath, newVmName, { isExternalSourceAllowed } = {}) {
  await assertVMNameAvailable(newVmName);

  const { xml, manifest, config } = await readBackupDomain(backupPath);

  const newBase = normalizeBasePath(getVMBasePath(newVmName));
  const diskPlan = planRestoredDisks(config, newBase);
  const newXml = await restoredDomainXml(xml, { newVmName, manifest, diskPlan, newBase, isExternalSourceAllowed });

  const payload = await openBackupPayload(backupPath, diskPlan);
  return { backupPath, newVmName, newBase, newXml, payload };
}

/**
 * Run a `planBackupRestore` plan: create the new VM directory, copy the
 * payload into it and define the VM.
 * @param {object} plan - from planBackupRestore
 * @param {{ populateVMDir?: (vmDir: string, ctx: { firstNicMac: string | null }) => Promise<void>,
 *   onProgress?: (event: { step: string, percent: number, currentFile: string }) => void }} [opts]
 *   populateVMDir: writes caller-owned files a backup does not hold (e.g. the
 *   cloud-init seed ISO) into the new VM directory once the payload is in
 *   place, before the domain is defined; `firstNicMac` is the restored VM's. A
 *   throw rolls the restore back like any other failure.
 *   onProgress: how far the copy of the disks is.
 * @returns { Promise<{ name: string }> }
 */
export async function restoreBackup({ backupPath, newVmName, newBase, newXml, payload }, { populateVMDir, onProgress } = {}) {
  try {
    // createOwnVMDir creates getVMBasePath(newVmName) — newBase — exclusively,
    // so removing it undoes the restore.
    await createOwnVMDir(newVmName);
    try {
      await copyBackupPayload(backupPath, payload, newBase, onProgress);
      if (populateVMDir) {
        await populateVMDir(newBase, { firstNicMac: parseVMFromXML(newXml).nics[0]?.mac ?? null });
      }
      try {
        await connectionState.connectIface.DomainDefineXML(newXml);
      } catch (err) {
        throw vmError('BACKUP_RESTORE_FAILED', `Failed to define restored VM "${newVmName}"`, err.message);
      }
    } catch (err) {
      await removeOwnVMDir(newBase);
      throw err;
    }
  } finally {
    await payload.close();
  }

  return { name: newVmName };
}
