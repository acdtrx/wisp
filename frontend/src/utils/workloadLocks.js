/**
 * When a workload's settings are locked: one rule per kind, the UI's. Every section that
 * edits a kind uses its rule for every field and control that needs the workload offline;
 * what works on a running workload (a VM's CD-ROM hot-plug, a container's env) is not
 * locked.
 */

/** A VM: its name, CPU and RAM, the Advanced offline-only fields, its disks and its NICs
 *  are editable only when it is shut off. */
export const vmLocked = (state) => state !== 'shutoff';

/** A container: its name and its network (MAC, interface) are editable only when it is
 *  stopped. */
export const containerLocked = (state) => state !== 'stopped';

/** Why a container in `state` cannot be backed up, as the end of "Unavailable: …"; null when it can. */
export function containerBackupOff(state) {
  if (state === 'broken') return 'its record cannot be read';
  return state === 'pausing' || state === 'unknown' ? 'not while it changes state' : null;
}
