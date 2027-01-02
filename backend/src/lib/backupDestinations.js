/**
 * Backup destinations for the one backup orchestration (lib/workloadBackup.js):
 * turns client-facing destination ids (`'local'` or the configured
 * `backupMountId`) into absolute roots, mounting an SMB share or an adopted
 * drive that is not mounted on the way, and runs one backup per destination as
 * a job's progress.
 */
import {
  getMountStatus, mountDisk, mountSMB, getDevices as getDiskDevices, refresh as refreshDiskSnapshot,
} from './storage/index.js';
import { createAppError } from './appErrors.js';
import { getSettings, getRawMounts } from './settings.js';

/**
 * The refusal when `mount` could not be mounted: one sentence, what is wrong and then
 * what to do. What the failure says goes between the two, in the cause, which the
 * detail carries after the message; of a drive that is not connected it says nothing more.
 */
function mountRefusal(mount, failure) {
  const name = `${mount.type === 'disk' ? 'Drive' : 'Share'} "${mount.label?.trim() || mount.mountPath}"`;
  if (mount.type === 'disk' && !getDiskDevices().some((d) => d.uuid === mount.uuid)) {
    return createAppError('BACKUP_MOUNT_FAILED', `${name} is not connected: plug it in and try again`);
  }
  const reason = (failure.raw ?? failure.message).replace(/[.\s]+$/, '');
  return createAppError('BACKUP_MOUNT_FAILED', `${name} could not be mounted`, `${reason}; check it in Host → Host Mgmt and try again`);
}

/**
 * Mount the backup mount unless it is mounted; BACKUP_MOUNT_FAILED when it cannot be.
 * A mount refused because another one (a second backup's, the hotplug's) came first
 * leaves it mounted, which is all that is asked.
 */
async function ensureMounted(mount) {
  const isMounted = async () => (await getMountStatus(mount.mountPath)).mounted;
  if (await isMounted()) return;
  try {
    if (mount.type === 'disk') {
      await mountDisk(mount.uuid, mount.mountPath, { fsType: mount.fsType, readOnly: mount.readOnly });
      refreshDiskSnapshot();
    } else {
      await mountSMB(mount.share, mount.mountPath, { username: mount.username, password: mount.password, ownerOnly: true });
    }
  } catch (err) {
    if (await isMounted()) return;
    throw mountRefusal(mount, err);
  }
}

/**
 * Resolve destination ids to backup roots, from the settings as they are now.
 *
 * @param {string[] | undefined} destinationIds - `'local'` and/or the configured backupMountId; none means `['local']`
 * @param {{ onUnmountable?: (id: string, err: Error) => void }} [opts] - given: a mount that
 *   cannot be mounted is told to it, with its BACKUP_MOUNT_FAILED, and left out
 * @returns {Promise<Array<{ id: string, path: string, label: string }>>}
 * @throws BACKUP_DEST_UNKNOWN (422) - id is neither 'local' nor the configured backup mount
 * @throws BACKUP_MOUNT_FAILED (503) - the share or the drive is not mounted and could not be
 * @throws BACKUP_DEST_NONE (422) - nothing resolved to a usable root
 */
export async function resolveBackupDestinations(destinationIds, { onUnmountable } = {}) {
  const settings = await getSettings();
  const rawMounts = await getRawMounts();
  const ids = Array.isArray(destinationIds) && destinationIds.length > 0 ? destinationIds : ['local'];
  const backupMountId = settings.backupMountId;
  const destinations = [];

  for (const id of ids) {
    if (id === 'local') {
      if (settings.backupLocalPath) {
        destinations.push({ id: 'local', path: settings.backupLocalPath, label: 'Local' });
      }
    } else if (backupMountId && id === backupMountId) {
      const dest = (rawMounts || []).find((d) => d.id === id);
      if (!dest) {
        throw createAppError('BACKUP_DEST_UNKNOWN', 'Invalid backup destination', 'Mount is not configured for backup');
      }
      const mountPath = dest.mountPath;
      if (!mountPath) continue;
      try {
        await ensureMounted(dest);
      } catch (err) {
        if (!onUnmountable || err.code !== 'BACKUP_MOUNT_FAILED') throw err;
        onUnmountable(id, err);
        continue;
      }
      destinations.push({
        id,
        path: mountPath,
        label: (dest.label && dest.label.trim()) || (dest.type === 'smb' ? 'Network' : 'Disk'),
      });
    } else {
      throw createAppError('BACKUP_DEST_UNKNOWN', 'Invalid backup destination', `Unknown or disallowed destination id: ${id}`);
    }
  }

  if (destinations.length === 0) {
    throw createAppError('BACKUP_DEST_NONE', 'No backup destination', 'No configured destination resolved for the requested ids');
  }
  return destinations;
}

/**
 * Run one backup per destination, in order, as a single job's progress stream
 * (docs/specs/BACKUPS.md, API). A finished destination emits
 * `destination-done`, never `done`: the job's own completion emits that, so a
 * later destination's failure still reaches the client as the job's error.
 *
 * @template T
 * @param {Array<{ id: string, path: string, label: string }>} destinations - from resolveBackupDestinations
 * @param {object} opts
 * @param {(event: object) => void} opts.push - job event sink (the job's `report`)
 * @param {(dest: { id: string, path: string, label: string },
 *          onProgress: (ev: { step: string, percent?: number, currentFile?: string }) => void) => Promise<T>} opts.backupOne
 * @param {(dest: { id: string, path: string, label: string }) => Promise<void>} [opts.afterEach] - runs after a destination finished (e.g. retention pruning)
 * @returns {Promise<T>} the last destination's result
 */
export async function backupToEachDestination(destinations, { push, backupOne, afterEach }) {
  const multi = destinations.length > 1;
  let lastResult;
  let lastKey = null;
  for (const [index, dest] of destinations.entries()) {
    const base = (index / destinations.length) * 100;
    const span = 100 / destinations.length;
    try {
      lastResult = await backupOne(dest, (ev) => {
        const out = {
          step: ev.step,
          percent: ev.percent != null ? Math.round(base + (ev.percent / 100) * span) : undefined,
          currentFile: multi && ev.currentFile ? `${dest.label}: ${ev.currentFile}` : ev.currentFile,
        };
        /* Scaling into a slice maps several manager percents onto one job percent — skip repeats. */
        const key = `${out.step}|${out.percent}|${out.currentFile}`;
        if (key === lastKey) return;
        lastKey = key;
        push(out);
      });
    } catch (err) {
      if (multi) err.message = `${dest.label}: ${err.message}`;
      throw err;
    }
    push({
      step: 'destination-done',
      destinationId: dest.id,
      percent: Math.round(base + span),
      currentFile: `${dest.label} backup complete`,
    });
    if (afterEach) await afterEach(dest);
  }
  return lastResult;
}
