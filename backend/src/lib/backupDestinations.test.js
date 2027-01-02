/*
 * The backup mount at a backup's start, a share or an adopted drive, with the mounts and
 * the settings stood in (node --test --experimental-test-module-mocks).
 */
import { beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';

import { createAppError, errorBody } from './appErrors.js';

const DRIVE = { id: 'usb', type: 'disk', label: 'USB backups', mountPath: '/mnt/wisp/usb', uuid: 'AB-12', fsType: 'ext4', readOnly: false };
const SHARE = { id: 'nas', type: 'smb', label: 'NAS', mountPath: '/mnt/wisp/nas', share: '//nas/backups', username: 'u', password: 'p' };

/** The host: what is mounted, the drives that are plugged in, the mounts that were asked, how
 *  they fail, and whether another mount comes first each time. */
let host;
/** The configured backup mount. */
let mount;

const url = (path) => new URL(path, import.meta.url).href;
async function makeMount(...args) {
  host.made.push(args);
  if (host.fails) throw host.fails;
  host.mounted.add(args[1]);
  if (host.beaten) throw createAppError('DISK_MOUNT_UNAVAILABLE', 'Disk mount failed: already mounted', 'already mounted');
}
mock.module(url('./storage/index.js'), {
  exports: {
    getMountStatus: async (path) => ({ mounted: host.mounted.has(path) }),
    mountDisk: makeMount,
    mountSMB: makeMount,
    getDevices: () => host.drives.map((uuid) => ({ uuid })),
    refresh() {},
  },
});
mock.module(url('./settings.js'), {
  exports: {
    getSettings: async () => ({ backupLocalPath: '/var/lib/wisp/backups', backupMountId: mount.id }),
    getRawMounts: async () => [mount],
  },
});

const { resolveBackupDestinations } = await import('./backupDestinations.js');

beforeEach(() => {
  host = { mounted: new Set(), drives: ['AB-12'], made: [], fails: null, beaten: false };
  mount = DRIVE;
});

test('a drive that is not mounted is mounted for the backup, and one that is mounted is used as it is', async () => {
  const destination = [{ id: 'usb', path: '/mnt/wisp/usb', label: 'USB backups' }];
  assert.deepEqual(await resolveBackupDestinations(['usb']), destination);
  assert.deepEqual(host.made, [['AB-12', '/mnt/wisp/usb', { fsType: 'ext4', readOnly: false }]]);
  assert.deepEqual(await resolveBackupDestinations(['usb']), destination);
  assert.equal(host.made.length, 1);
});

test('a drive that is away, or that does not mount, is refused by name, saying what to do', async () => {
  host.fails = createAppError('DISK_MOUNT_UNAVAILABLE', 'Disk mount failed: no such filesystem');
  host.drives = [];
  await assert.rejects(resolveBackupDestinations(['local', 'usb']), (err) => err.code === 'BACKUP_MOUNT_FAILED'
    && /^Drive "USB backups" is not connected: plug it in/.test(errorBody(err).detail));
  host.drives = ['AB-12'];
  await assert.rejects(resolveBackupDestinations(['usb']), (err) => err.code === 'BACKUP_MOUNT_FAILED'
    && /^Drive "USB backups" could not be mounted: check it/.test(errorBody(err).detail));
});

test('a share is mounted for its owner only, and refused by name when it does not mount', async () => {
  mount = SHARE;
  await resolveBackupDestinations(['nas']);
  assert.deepEqual(host.made, [['//nas/backups', '/mnt/wisp/nas', { username: 'u', password: 'p', ownerOnly: true }]]);
  host.mounted.clear();
  host.fails = createAppError('SMB_UNAVAILABLE', 'Failed to mount //nas/backups', 'No route to host');
  await assert.rejects(resolveBackupDestinations(['nas']), (err) => err.code === 'BACKUP_MOUNT_FAILED'
    && /^Share "NAS" could not be mounted/.test(errorBody(err).detail));
});

test('a mount that another one beat to it is no failure: the destination is used', async () => {
  for (const destination of [DRIVE, SHARE]) {
    mount = destination;
    host.beaten = true;
    assert.deepEqual((await resolveBackupDestinations([destination.id])).map((d) => d.path), [destination.mountPath]);
  }
});

test('who goes on without a mount that cannot be mounted is told of it, and gets the other destinations', async () => {
  host.fails = createAppError('DISK_MOUNT_UNAVAILABLE', 'Disk mount failed: no such filesystem');
  const told = [];
  const onUnmountable = (id, err) => told.push([id, err.code]);
  assert.deepEqual((await resolveBackupDestinations(['usb', 'local'], { onUnmountable })).map((d) => d.id), ['local']);
  assert.deepEqual(told, [['usb', 'BACKUP_MOUNT_FAILED']]);
  await assert.rejects(resolveBackupDestinations(['usb'], { onUnmountable }), { code: 'BACKUP_DEST_NONE' });
});
