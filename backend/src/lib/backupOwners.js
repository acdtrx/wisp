/**
 * Whose backup a backup is (docs/specs/BACKUPS.md, What a backup is), app glue: the
 * one rule, which the lists, the retention and a restore in place share. The managers
 * read the backups alone, without their daemons (migration 0007 lists them before
 * either is connected), and answer what each manifest holds as the id.
 */
import { createAppError } from './appErrors.js';
import { listBackups, listVMs } from './vmManager/index.js';
import { listContainerBackups, listReadableContainers } from './containerManager/index.js';

/** The id a manifest records, or null for none: anything but a non-empty string is none. */
function recordedId(workloadId) {
  return typeof workloadId === 'string' && workloadId !== '' ? workloadId : null;
}

/**
 * Whether the live `workload` is the one a backup was taken from: the workload with
 * the id its manifest records, or, when it records none, the one with its folder's
 * name.
 * @param {{ name: string, uuid: string | null }} workload
 * @param {unknown} workloadId - what the manifest holds
 * @param {string} folderName
 */
function isBackupOf(workload, workloadId, folderName) {
  const id = recordedId(workloadId);
  return id ? workload.uuid === id : workload.name === folderName;
}

/** `rows` with `workload`, the name its workload has now (null: none here), in place of the recorded id. */
function withWorkload(rows, workloads, folderNameOf) {
  return rows.map(({ workloadId, ...row }) => ({
    ...row,
    workload: workloads.find((w) => isBackupOf(w, workloadId, folderNameOf(row)))?.name ?? null,
  }));
}

/**
 * The VM backups at `destinations`, each with its `workload`. Without libvirt it
 * throws the VM list's error: whose they are is then unknown, which is not "nobody's".
 */
export async function listOwnedVmBackups(destinations) {
  const [rows, vms] = await Promise.all([listBackups(destinations), listVMs()]);
  return withWorkload(rows, vms, (row) => row.vmName);
}

/**
 * The same for containers, from their records, so with containerd away too. A container
 * whose record cannot be read owns none until it is repaired: its backups are still
 * listed, to restore as new.
 * @param {Array<{ id: string, path: string, label: string }>} destinations
 * @param {Map<string, object>} [manifests] - those a caller that lists again has read (`listContainerBackups`)
 */
export async function listOwnedContainerBackups(destinations, manifests) {
  const [rows, containers] = await Promise.all([listContainerBackups(destinations, manifests), listReadableContainers()]);
  return withWorkload(rows, containers, (row) => row.name);
}

/**
 * Refuse to restore `backup` (`readContainerBackup`'s answer, from the folder
 * `folderName`) over `live` unless it is that container's. One that records no id must
 * also name it in its manifest: its folder is then all that ties it to the container.
 */
export function assertBackupOfContainer(live, { workloadId, sourceName }, folderName) {
  if (!isBackupOf(live, workloadId, folderName)) {
    throw createAppError('BACKUP_INVALID', `This backup does not belong to container "${live.name}": restore it as a new container instead`);
  }
  if (!recordedId(workloadId) && sourceName !== live.name) {
    throw createAppError('BACKUP_INVALID', `This backup's manifest names container "${sourceName}", not "${live.name}": restore it as a new container instead`);
  }
}
