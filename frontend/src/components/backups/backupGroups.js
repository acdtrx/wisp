import { isBroken } from '../../utils/brokenContainer.js';

/** A backup list's row, VM or container, in one shape. */
function backupOf(kind, row) {
  return {
    kind,
    /* The backup's folder: what a command names it by, which may be an earlier name of its workload. */
    name: kind === 'vm' ? row.vmName : row.name,
    timestamp: row.timestamp,
    destinationId: row.destinationId,
    destinationLabel: row.destinationLabel,
    sizeBytes: row.sizeBytes,
    /* A backup row may carry no `origin` (one on a backup mount that was unmounted when
     * migration 0007 ran); it is shown as manual — never auto-pruned, as the server
     * treats it. */
    origin: row.origin === 'scheduled' ? 'scheduled' : 'manual',
  };
}

/**
 * The Backups view's cards: one for each live workload, with the backups the server says
 * are its own (`workload`), and one for each folder name whose backups belong to none (a
 * deleted workload). The two can share a name; the last attempt is the live one's then.
 * While a container is broken the server cannot say which are its own: its card has those
 * of the folder with its name.
 * Live ones first, then by name; each one's backups newest first.
 *
 * @param {{ vms: object[], containers: object[], vmBackups: object[], containerBackups: object[],
 *           status: { vms?: object, containers?: object } | null }} lists
 */
export function groupBackups({ vms, containers, vmBackups, containerBackups, status }) {
  const groups = new Map();
  const ensure = (kind, name, live) => {
    const key = `${kind}:${live ? 'live' : 'deleted'}:${name}`;
    let group = groups.get(key);
    if (!group) {
      group = { key, kind, name, live, state: 'unknown', autoBackup: false, backups: [] };
      groups.set(key, group);
    }
    return group;
  };
  const broken = new Set(containers.filter(isBroken).map((c) => c.name));
  const add = (kind, row) => {
    const backup = backupOf(kind, row);
    const live = row.workload != null || (kind === 'container' && broken.has(backup.name));
    ensure(kind, row.workload ?? backup.name, live).backups.push(backup);
  };

  for (const vm of vms) ensure('vm', vm.name, true).state = vm.state;
  for (const c of containers) Object.assign(ensure('container', c.name, true), { state: c.state, autoBackup: !!c.autoBackup });
  for (const row of vmBackups) add('vm', row);
  for (const row of containerBackups) add('container', row);

  for (const group of groups.values()) {
    group.backups.sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));
    group.totalBytes = group.backups.reduce((sum, b) => sum + (b.sizeBytes || 0), 0);
    const ownsName = group.live || !groups.has(`${group.kind}:live:${group.name}`);
    group.status = (ownsName && status?.[group.kind === 'vm' ? 'vms' : 'containers']?.[group.name]) || null;
  }
  return [...groups.values()].sort((a, b) => {
    if (a.live !== b.live) return a.live ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}
