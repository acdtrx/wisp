/**
 * vmManager / containerManager wiring shared by the backend's normal work
 * (`src/index.js`) and its start-time migrations (`lib/stateMigrations.js`).
 * Both configure and connect the managers identically, or a migration would
 * act on a differently configured host than the app it migrates for.
 */
import { getConfigSync } from './config.js';
import {
  configure as configureVmManager,
  connect as connectLibvirt,
  disconnect as disconnectLibvirt,
} from './vmManager/index.js';
import {
  configure as configureContainerManager,
  connect as connectContainerd,
  disconnect as disconnectContainerd,
} from './containerManager/index.js';
import { configure as configureHost } from './host/index.js';
import { configure as configureStorage } from './storage/index.js';
import { configure as configureNetworking } from './networking/index.js';
import { configure as configureMdns } from './mdns/index.js';
import { acquireContainerOperationLockWhenFree, tryAcquireContainerOperationLock } from './containerOperationLock.js';

/**
 * Hand the fenced modules what they may not import: the start's logger to each,
 * and to the managers their paths, the storage-mount resolver and the
 * container operation lock. Call before any of their code runs. `getConfig` is
 * the strict `getConfigSync`; the migrations pass the tolerant reader
 * (migrations/lib/tolerantConfig.js), since they run before migration 0007 has
 * repaired an older file. The resolver reads it at each call: the file is small
 * and the OS caches it.
 */
export function configureManagers({ getConfig = getConfigSync, logger } = {}) {
  const cfg = getConfig();
  configureHost({ logger });
  configureStorage({ logger });
  configureNetworking({ logger });
  configureMdns({ logger });
  configureVmManager({ vmsPath: cfg.vmsPath, logger });
  configureContainerManager({
    logger,
    containersPath: cfg.containersPath,
    resolveMount: (id) => {
      if (typeof id !== 'string' || !id) return null;
      const mounts = getConfig().mounts || [];
      const m = mounts.find((x) => x && x.id === id);
      return m ? { id: m.id, mountPath: m.mountPath, label: m.label } : null;
    },
    tryAcquireOperationLock: tryAcquireContainerOperationLock,
    acquireOperationLockWhenFree: acquireContainerOperationLockWhenFree,
  });
}

/**
 * Connect to libvirt and containerd. A failed connection is logged, not thrown:
 * each manager's operations then report it themselves, and one daemon that is
 * away leaves the other manager working.
 *
 * `watchEvents: false`, for the migrations, subscribes to no daemon event: no
 * restart policy, no network events, no list caches and none of the writes that
 * events cause, so every write made is one the migrations record.
 */
export async function connectManagers(log, { watchEvents = true } = {}) {
  try {
    await connectLibvirt({ watchEvents });
  } catch (err) {
    log.warn({ err }, watchEvents
      ? 'libvirt connection failed — retrying; VM operations unavailable until it connects'
      : 'libvirt connection failed — VM operations unavailable');
  }

  try {
    await connectContainerd({ watchEvents });
  } catch (err) {
    log.warn({ err }, 'containerd connection failed — container operations will be unavailable');
  }
}

export function disconnectManagers() {
  disconnectLibvirt();
  disconnectContainerd();
}
