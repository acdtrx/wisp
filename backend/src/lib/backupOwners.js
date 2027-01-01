/**
 * Whose backup a backup is (docs/specs/BACKUPS.md, What a backup is), app glue: the
 * one rule, which the lists, the retention and a restore in place share. The managers
 * read the backups alone, without their daemons (migration 0007 lists them before
 * either is connected), and answer the id each manifest records.
 */
import { listBackups, listVMs } from './vmManager/index.js';
import { listContainerBackups, listContainers } from './containerManager/index.js';

/**
 * Whether the live `workload` is the one a backup was taken from: the workload with
 * the id its manifest records, or, when it records none, the one with its folder's
 * name.
 * @param {{ name: string, uuid: string | null }} workload
 * @param {{ workloadId: string | null, folderName: string }} backup
 */
export function isBackupOf(workload, { workloadId, folderName }) {
  return workloadId ? workload.uuid === workloadId : workload.name === folderName;
}

/** `rows` with `workload`, the name its workload has now (null: none here), in place of the recorded id. */
function withWorkload(rows, workloads, folderNameOf) {
  return rows.map(({ workloadId, ...row }) => {
    const backup = { workloadId, folderName: folderNameOf(row) };
    return { ...row, workload: workloads.find((w) => isBackupOf(w, backup))?.name ?? null };
  });
}

/**
 * The VM backups at `destinations`, each with its `workload`. Without libvirt it
 * throws the VM list's error: whose they are is then unknown, which is not "nobody's".
 */
export async function listOwnedVmBackups(destinations) {
  const [rows, vms] = await Promise.all([listBackups(destinations), listVMs()]);
  return withWorkload(rows, vms, (row) => row.vmName);
}

/** The same for containers, whose list needs containerd. */
export async function listOwnedContainerBackups(destinations) {
  const [rows, containers] = await Promise.all([listContainerBackups(destinations), listContainers()]);
  return withWorkload(rows, containers, (row) => row.name);
}
