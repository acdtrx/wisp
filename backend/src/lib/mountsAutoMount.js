/**
 * Boot-time mount reconciliation and hotplug handlers.
 *
 * Startup: mount configured SMB shares (and any adopted disk that happens to be present),
 * then hard-converge — anything under /mnt/wisp/ not in config gets lazy-unmounted.
 *
 * Hotplug: on disk insertion, auto-mount adopted disks whose UUID appeared.
 * On disk removal, lazy-unmount the stale mountPath so the kernel cleans up.
 */
import { getRawMounts, getSettings, MOUNT_ROOT } from './settings.js';
import {
  getMountStatus, mountSMB, unmountSMB,
  mountDisk, unmountDisk,
  getDevices as getDiskDevices,
  onChange as onDiskChange,
  refresh as refreshDiskSnapshot,
  readMountTable,
} from './storage/index.js';

/**
 * Mount points strictly under MOUNT_ROOT that no configured mount owns, in
 * unmount order: what lies on top first. MOUNT_ROOT itself may be the host's
 * own mount, and is never one. A path with stacked mounts appears once per
 * mount, so each one gets detached.
 * @param {import('./storage/mountTable.js').MountEntry[]} mountTable
 * @param {Set<string>} configuredPaths
 * @returns {string[]}
 */
export function findOrphanMounts(mountTable, configuredPaths) {
  return mountTable
    .map((e) => e.mountPoint)
    .filter((p) => p.startsWith(`${MOUNT_ROOT}/`) && !configuredPaths.has(p))
    .reverse();
}

/**
 * Startup reconciliation. Awaited before the HTTP server listens.
 * @param {{ info: Function, warn: Function }} log
 */
export async function ensureMounts(log) {
  const mounts = await getRawMounts();
  const { backupMountId } = await getSettings();
  const configuredPaths = new Set(mounts.map((d) => d.mountPath));

  for (const mountPath of findOrphanMounts(readMountTable(), configuredPaths)) {
    try {
      await unmountSMB(mountPath, { lazy: true });
      log.info({ mountPath }, 'Hard-converge: unmounted orphan mount');
    } catch (err) {
      log.warn({ err, mountPath }, 'Hard-converge: failed to unmount orphan');
    }
  }

  const presentDiskUuids = new Set(getDiskDevices().map((d) => d.uuid));

  for (const d of mounts) {
    if (d.autoMount === false) continue;
    if (d.type === 'smb') {
      try {
        const { mounted } = await getMountStatus(d.mountPath);
        if (mounted) continue;
        await mountSMB(d.share, d.mountPath, {
          username: d.username, password: d.password, ownerOnly: d.id === backupMountId,
        });
        log.info({ id: d.id, mountPath: d.mountPath }, 'SMB mounted at startup');
      } catch (err) {
        log.warn({ err, id: d.id, mountPath: d.mountPath }, 'SMB auto-mount failed');
      }
    } else if (d.type === 'disk') {
      if (!presentDiskUuids.has(d.uuid)) continue;
      try {
        const { mounted } = await getMountStatus(d.mountPath);
        if (mounted) continue;
        await mountDisk(d.uuid, d.mountPath, { fsType: d.fsType, readOnly: d.readOnly });
        log.info({ id: d.id, mountPath: d.mountPath, uuid: d.uuid }, 'Disk mounted at startup');
        refreshDiskSnapshot();
      } catch (err) {
        log.warn({ err, id: d.id, mountPath: d.mountPath, uuid: d.uuid }, 'Disk auto-mount failed');
      }
    }
  }
}

/**
 * Every 5 minutes, try again the auto-mount SMB shares that are not mounted:
 * `ensureMounts` tries once, at the start, when the server or the network may
 * not be up. Disks are left to their insertion (`installMountHotplugHandlers`).
 * Returns a stop function for shutdown.
 *
 * @param {{ info: Function, warn: Function }} log
 */
const AUTO_MOUNT_RETRY_INTERVAL_MS = 5 * 60 * 1000;

export function startAutoMountRetry(log) {
  const tick = async () => {
    let mounts;
    let backupMountId;
    try {
      mounts = await getRawMounts();
      ({ backupMountId } = await getSettings());
    } catch (err) {
      log.warn({ err }, 'Auto-mount retry: could not read settings');
      return;
    }
    for (const d of mounts) {
      if (d.autoMount === false) continue;
      if (d.type !== 'smb') continue;
      try {
        const { mounted } = await getMountStatus(d.mountPath);
        if (mounted) continue;
        await mountSMB(d.share, d.mountPath, {
          username: d.username, password: d.password, ownerOnly: d.id === backupMountId,
        });
        log.info({ id: d.id, mountPath: d.mountPath }, 'SMB mounted on retry');
      } catch (err) {
        /* swallow — next tick will retry */
        log.warn({ err: err.message, id: d.id }, 'SMB auto-mount retry failed');
      }
    }
  };

  const interval = setInterval(tick, AUTO_MOUNT_RETRY_INTERVAL_MS);
  interval.unref();
  return () => clearInterval(interval);
}

/**
 * Subscribe to diskMonitor for hotplug events. Returns an unsubscribe fn.
 * @param {{ info: Function, warn: Function }} log
 */
export function installMountHotplugHandlers(log) {
  let lastUuids = new Set(getDiskDevices().map((d) => d.uuid));

  return onDiskChange(async () => {
    const current = getDiskDevices();
    const currentUuids = new Set(current.map((d) => d.uuid));
    const appeared = [...currentUuids].filter((u) => !lastUuids.has(u));
    const disappeared = [...lastUuids].filter((u) => !currentUuids.has(u));
    lastUuids = currentUuids;

    if (appeared.length === 0 && disappeared.length === 0) return;

    let configured;
    try {
      configured = await getRawMounts();
    } catch (err) {
      log.warn({ err }, 'Could not read mount settings during hotplug');
      return;
    }
    const diskConfig = configured.filter((m) => m.type === 'disk');

    for (const uuid of appeared) {
      const cfg = diskConfig.find((m) => m.uuid === uuid);
      if (!cfg) continue;
      if (cfg.autoMount === false) continue;
      try {
        const { mounted } = await getMountStatus(cfg.mountPath);
        if (mounted) continue;
        await mountDisk(uuid, cfg.mountPath, { fsType: cfg.fsType, readOnly: cfg.readOnly });
        log.info({ uuid, mountPath: cfg.mountPath }, 'Disk auto-mounted on insertion');
        refreshDiskSnapshot();
      } catch (err) {
        log.warn({ err, uuid, mountPath: cfg.mountPath }, 'Disk auto-mount on insertion failed');
      }
    }

    for (const uuid of disappeared) {
      const cfg = diskConfig.find((m) => m.uuid === uuid);
      if (!cfg) continue;
      try {
        await unmountDisk(cfg.mountPath, { lazy: true });
        log.info({ uuid, mountPath: cfg.mountPath }, 'Disk lazy-unmounted after removal');
      } catch (err) {
        log.warn({ err, uuid, mountPath: cfg.mountPath }, 'Disk lazy-unmount on removal failed');
      }
    }
  });
}
