/**
 * Deleting a container: its task, services, network, snapshot, containerd
 * record and folder. Every step goes by the container's name but the release of its
 * address, which names its bridge, so a broken container is deleted as any other is.
 */
import { join } from 'node:path';
import { access, rm, readdir } from 'node:fs/promises';

import {
  containerError, containerState, getClient, callUnary, isWispError, wrapContainerError,
} from './containerManagerConnection.js';
import { getContainerDir, getContainerFilesDir, getContainerNetnsPath } from './containerPaths.js';
import { releaseNetworkLease, removeContainerNetns } from './containerManagerNetwork.js';
import { getTaskState, waitForStop } from './containerManagerLifecycle.js';
import { isTaskOn } from './containerTask.js';
import { noteIntentionalStop } from './containerManagerRestartState.js';
import { deregisterServicesForContainer } from '../../mdns/index.js';
import { getDefaultBridge } from '../../networking/index.js';
import { isContainerRecordUnreadable } from '../containerManagerShared.js';
import { readContainerConfig, notifyContainerConfigWrite } from './containerManagerConfigIo.js';
import { SNAPSHOTTER, SNAPSHOT_REMOVE_DEADLINE_MS } from './containerManagerSnapshot.js';

/**
 * Remove a container's folder: everything, or with `deleteFiles` false
 * everything but `files/` (the folder goes too when `files/` is empty).
 * `container.json` goes last, so a removal that fails leaves the container
 * listed and its delete can be run again.
 */
async function removeContainerFolder(name, deleteFiles) {
  const containerDir = getContainerDir(name);
  let entries;
  try {
    entries = await readdir(containerDir);
  } catch (err) {
    if (err?.code === 'ENOENT') return;
    throw err;
  }
  for (const entry of entries) {
    if (entry === 'container.json' || (!deleteFiles && entry === 'files')) continue;
    await rm(join(containerDir, entry), { recursive: true, force: true });
  }
  await rm(join(containerDir, 'container.json'), { recursive: true, force: true });
  let kept = [];
  if (!deleteFiles) {
    try {
      kept = await readdir(getContainerFilesDir(name));
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
  }
  if (kept.length === 0) await rm(containerDir, { recursive: true, force: true });
}

function pathExists(path) {
  return access(path).then(() => true, () => false /* a path access refuses is not there for this check */);
}

/**
 * The container's network, for the release of its address. A broken container's bridge
 * is not known: the host's default one stands in, where most containers are, and the log
 * says so. With no default bridge the release fails, which the delete reports.
 */
async function networkToRelease(name) {
  try {
    return (await readContainerConfig(name)).network;
  } catch (err) {
    if (!isContainerRecordUnreadable(err)) throw err;
    const bridge = await getDefaultBridge().catch(() => null /* not known either: the release says it failed */);
    containerState.logger?.warn?.(
      { container: name, bridge, err: err.message, detail: err.raw },
      '[containerManager] deleting a broken container: its bridge is not known, so its address is released on the default one',
    );
    return { interface: bridge };
  }
}

/** containerd's answer for an object that is not there: for a delete, already done. */
async function unlessGone(promise) {
  try {
    await promise;
  } catch (err) {
    if (err.code !== 'CONTAINER_NOT_FOUND') throw err;
  }
}

/**
 * Delete a container, with `deleteFiles` false keeping its files/. A step that
 * fails stops the delete there and names itself; the container is still listed,
 * and a second delete carries on, since each step takes "not there" as done. A
 * network lease that cannot be released is the exception: the rest runs, and the
 * delete ends as CONTAINER_DELETE_INCOMPLETE naming it.
 */
export async function deleteContainer(name, deleteFiles = true) {
  const step = async (what, fn) => {
    try {
      await fn();
    } catch (err) {
      throw wrapContainerError(isWispError(err) ? err.code : 'INTERNAL_ERROR', `Could not delete container "${name}": ${what} failed`, err);
    }
  };

  noteIntentionalStop(name);
  await step('stopping its task', async () => {
    const task = await getTaskState(name);
    if (!task) return;
    if (isTaskOn(task)) {
      noteIntentionalStop(name, task.pid);
      await unlessGone(callUnary(getClient('tasks'), 'kill', { containerId: name, signal: 9, all: true }));
      if (!(await waitForStop(name, 15000))) {
        throw containerError('CONTAINERD_ERROR', `Container "${name}" did not stop within 15 s of being killed`);
      }
    }
    await unlessGone(callUnary(getClient('tasks'), 'delete', { containerId: name }));
  });
  /* Services (SRV/TXT) are deregistered here after the task is gone so we
   * never have a window where a service resolves to a tearing-down container.
   * The A record is Wisp glue's to withdraw. */
  await deregisterServicesForContainer(name);

  // A lease that cannot be released (the CNI DHCP daemon down) does not stop
  // the delete: the netns goes, the rest runs, and the delete ends saying so.
  let leaseError = null;
  await step('tearing down its network', async () => {
    if (!(await pathExists(getContainerNetnsPath(name)))) return;
    const network = await networkToRelease(name);
    try {
      await releaseNetworkLease(name, network);
    } catch (err) {
      leaseError = err;
    }
    await removeContainerNetns(name);
  });

  await step('removing its snapshot', () => unlessGone(callUnary(
    getClient('snapshots'), 'remove', { snapshotter: SNAPSHOTTER, key: name }, { deadlineMs: SNAPSHOT_REMOVE_DEADLINE_MS },
  )));

  await step('removing it from containerd', () => unlessGone(callUnary(getClient('containers'), 'delete', { id: name })));

  containerState.containerStartTimes.delete(name);

  try {
    await step(`removing its folder ${getContainerDir(name)}`, () => removeContainerFolder(name, deleteFiles));
  } finally {
    // The earlier containerd /containers/delete event already triggered a cache
    // refresh while container.json was still on disk: read the list again now
    // that the folder is gone, or partly gone.
    notifyContainerConfigWrite(name);
  }

  if (leaseError) {
    throw wrapContainerError(
      'CONTAINER_DELETE_INCOMPLETE',
      `Container "${name}" was deleted, but its network lease was not released`,
      leaseError,
    );
  }
}
