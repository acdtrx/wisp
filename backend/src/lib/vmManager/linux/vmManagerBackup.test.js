/*
 * Restore planning against a backup on disk and a stand-in libvirt with no domains:
 * a backup made by an older Wisp (no profile, or a manifest without the VM's name or
 * directory) is refused before anything is created. And a backup's delete, against a
 * destination on disk.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { connectionState } from './vmManagerConnection.js';
import { setVmManagerPaths } from './vmManagerPaths.js';
import { deleteBackup, planBackupRestore } from './vmManagerBackup.js';

let root;

/** A backup directory holding a manifest and the domain XML (no disks). */
function backup(name, metadata, manifest = { vmName: name, vmBasePath: `/var/lib/wisp/vms/${name}`, timestamp: '20261101-000000' }, cpu = '') {
  const dir = path.join(root, 'backups', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  writeFileSync(path.join(dir, 'domain.xml'), `<domain type="kvm"><name>${name}</name>${metadata}${cpu}<devices><interface type="bridge"><mac address="52:54:00:00:00:01"/><source bridge="br0"/></interface></devices></domain>`);
  return dir;
}

before(() => {
  root = mkdtempSync(path.join(tmpdir(), 'wisp-restore-test-'));
  setVmManagerPaths({ vmsPath: path.join(root, 'vms') });
  connectionState.connectIface = {
    DomainLookupByName: async () => { throw new Error('Domain not found'); },
    GetCapabilities: async () => '<capabilities><host><cpu><vendor>Intel</vendor></cpu></host></capabilities>',
  };
});
after(() => rmSync(root, { recursive: true, force: true }));

test('a backup made before profiles is refused, and nothing is created', async () => {
  const dir = backup('old', '');
  await assert.rejects(
    planBackupRestore(dir, 'old-copy'),
    (err) => err.code === 'BACKUP_INVALID' && /before VM profiles/.test(err.message),
  );
  assert.equal(existsSync(path.join(root, 'vms', 'old-copy')), false);
});

test('a backup with a profile is planned, the profile kept', async () => {
  const dir = backup('new', '<metadata><wisp:prefs xmlns:wisp="https://wisp.local/app"><wisp:profile>other</wisp:profile></wisp:prefs></metadata>');
  const plan = await planBackupRestore(dir, 'new-copy');
  try {
    assert.match(plan.newXml, /<wisp:profile>other<\/wisp:profile>/);
    assert.match(plan.newXml, /<name>new-copy<\/name>/);
  } finally {
    await plan.payload.close();
  }
});

test('a restore settles nested virtualization for this host: the other maker\'s feature becomes this one\'s, and no word of it is off', async () => {
  const profile = '<metadata><wisp:prefs xmlns:wisp="https://wisp.local/app"><wisp:profile>other</wisp:profile></wisp:prefs></metadata>';
  const restored = async (name, feature, mode = 'host-passthrough') => {
    const dir = backup(name, profile, undefined, `<cpu mode="${mode}">${feature}</cpu>`);
    const plan = await planBackupRestore(dir, `${name}-copy`);
    await plan.payload.close();
    return [...plan.newXml.matchAll(/<feature policy="(\w+)" name="(\w+)"/g)].map((m) => `${m[1]} ${m[2]}`);
  };
  assert.deepEqual(await restored('amd-on', '<feature policy="require" name="svm"/>'), ['require vmx']);
  assert.ok((await restored('amd-off', '<feature policy="disable" name="svm"/>')).includes('disable vmx'));
  assert.deepEqual(await restored('intel-off', '<feature policy="disable" name="vmx"/>'), ['disable vmx']);
  assert.deepEqual(await restored('intel-on', '<feature policy="require" name="vmx"/>'), ['require vmx']);
  assert.deepEqual(await restored('unsaid', ''), ['disable vmx']);
  assert.deepEqual(await restored('unsaid-model', '', 'host-model'), []);
});

test('a backup whose manifest does not name the VM\'s directory is refused, and nothing is created', async () => {
  const profile = '<metadata><wisp:prefs xmlns:wisp="https://wisp.local/app"><wisp:profile>other</wisp:profile></wisp:prefs></metadata>';
  const dir = backup('older', profile, { vmName: 'older', timestamp: '20261101-000000' });
  await assert.rejects(
    planBackupRestore(dir, 'older-copy'),
    (err) => err.code === 'BACKUP_INVALID' && /does not name its VM and the VM's directory/.test(err.message),
  );
  assert.equal(existsSync(path.join(root, 'vms', 'older-copy')), false);
});

test('deleting a VM\'s last backup removes its folder; one that still holds a backup stays', async () => {
  const dest = path.join(root, 'dest');
  const folder = path.join(dest, 'vms', 'v');
  mkdirSync(path.join(folder, '2026-11-01T00-00-00'), { recursive: true });
  mkdirSync(path.join(folder, '2026-11-02T00-00-00'), { recursive: true });
  writeFileSync(path.join(folder, '2026-11-02T00-00-00', 'manifest.json'), '{}');

  await deleteBackup(path.join(folder, '2026-11-01T00-00-00'), [dest]);
  assert.equal(existsSync(path.join(folder, '2026-11-02T00-00-00')), true);

  await deleteBackup(path.join(folder, '2026-11-02T00-00-00'), [dest]);
  assert.equal(existsSync(folder), false);
  assert.equal(existsSync(path.join(dest, 'vms')), true);
});
