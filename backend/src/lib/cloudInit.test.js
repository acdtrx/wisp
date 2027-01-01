/*
 * The seed a VM's cloud-init config builds, with the seed tool stood in for: its fake
 * keeps the user-data and the meta-data it is given and leaves an empty ISO. vmManager is mocked, the VMs'
 * folder is a temporary one (WISP_CONFIG_PATH, set before the settings module loads).
 */
import { after, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import * as childProcess from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { load as yamlLoad } from 'js-yaml';

const dir = mkdtempSync(path.join(tmpdir(), 'wisp-cloud-init-test-'));
process.env.WISP_CONFIG_PATH = path.join(dir, 'wisp-config.json');
writeFileSync(process.env.WISP_CONFIG_PATH, JSON.stringify({ vmsPath: path.join(dir, 'vms') }));

const HASH = '$6$salt$hash';
const storedFile = (vm) => path.join(dir, 'vms', vm, 'cloud-init.json');

/** VM `vm`'s cloud-init config on file, with a password. */
function storeWithPassword(vm) {
  mkdirSync(path.dirname(storedFile(vm)), { recursive: true });
  writeFileSync(storedFile(vm), JSON.stringify({ ...SETUP, password: '***', passwordHash: HASH }));
}

/** The user-data and the meta-data of the last seed built. */
let userData;
let metaData;

mock.module('node:child_process', {
  exports: {
    ...childProcess,
    execFile: (_tool, [isoPath, userDataPath, metaDataPath], _options, done) => {
      userData = yamlLoad(readFileSync(userDataPath, 'utf8'));
      metaData = yamlLoad(readFileSync(metaDataPath, 'utf8'));
      writeFileSync(isoPath, '');
      done(null, '', '');
    },
  },
});
mock.module(new URL('./vmManager/index.js', import.meta.url).href, {
  exports: {
    assertVMState: async (name) => {
      if (name === 'gone') throw Object.assign(new Error('VM "gone" not found'), { code: 'VM_NOT_FOUND' });
    },
    attachISO: async () => {},
    ejectISO: async () => {},
    getVMConfig: async () => ({ nics: [{ mac: firstNicMac }] }),
  },
});

const {
  detachCloudInitDisk, generateCloudInit, getCloudInitConfig, rebuildCloudInitISO, updateCloudInit,
} = await import('./cloudInit.js');

/** The MAC of the VMs' first adapter. */
const MAC = '52:54:00:00:00:01';
let firstNicMac;

const SETUP = { enabled: true, username: 'alex', installQemuGuestAgent: false, installAvahiDaemon: false };

after(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  userData = undefined;
  firstNicMac = MAC;
});

test('the option that installs avahi also sets publish-aaaa-on-ipv4=no and restarts it, in that order', async () => {
  await updateCloudInit('web', { ...SETUP, installAvahiDaemon: true });
  assert.deepEqual(userData.packages, ['avahi-daemon']);
  const [edit, restart] = userData.runcmd;
  assert.equal(edit[0], 'sed');
  assert.ok(edit.includes('/^\\[publish\\]/a publish-aaaa-on-ipv4=no'));
  assert.equal(edit.at(-1), '/etc/avahi/avahi-daemon.conf');
  assert.deepEqual(restart, ['systemctl', 'try-restart', 'avahi-daemon']);
});

test('the seed says nothing of the network, and a save with nothing edited after the create keeps its instance id', async () => {
  storeWithPassword('same');
  const setup = { ...SETUP, password: 'set' };
  await generateCloudInit('same', setup, MAC.toUpperCase());
  const { 'instance-id': id } = metaData;
  await updateCloudInit('same', setup);
  assert.equal('network' in userData, false);
  assert.equal(metaData['instance-id'], id);
  await updateCloudInit('same', { ...setup, username: 'other' });
  assert.notEqual(metaData['instance-id'], id);
});

test('a new MAC on the first adapter makes a new instance id: after a save, and by itself in a restore under the same name', async () => {
  storeWithPassword('moved');
  const setup = { ...SETUP, password: 'set' };
  const ids = [];
  const saved = async (mac) => {
    firstNicMac = mac;
    await updateCloudInit('moved', setup);
    ids.push(metaData['instance-id']);
  };
  await saved(MAC);
  await saved('52:54:00:00:00:02');
  await saved(MAC);
  assert.notEqual(ids[1], ids[0]);
  assert.equal(ids[2], ids[0]);
  const restored = async (mac) => {
    await rebuildCloudInitISO('moved', path.dirname(storedFile('moved')), mac);
    return metaData['instance-id'];
  };
  assert.notEqual(await restored('52:54:00:00:00:03'), ids[0]);
  assert.equal(await restored(MAC), ids[0]);
});

test('a setup without avahi leaves its config alone', async () => {
  await updateCloudInit('web', SETUP);
  assert.equal('packages' in userData, false);
  assert.equal('runcmd' in userData, false);
});

test('a save that echoes the password as set keeps the stored one', async () => {
  storeWithPassword('kept');
  await updateCloudInit('kept', { ...SETUP, password: 'set' });
  const user = userData.users[1];
  assert.deepEqual([user.lock_passwd, user.passwd], [false, HASH]);
  assert.equal(userData.chpasswd.users[0].password, HASH);
  assert.equal((await getCloudInitConfig('kept')).password, 'set');
});

test('an empty password removes the stored one: its hash leaves the file, and the seed locks the password', async () => {
  storeWithPassword('cleared');
  await updateCloudInit('cleared', { ...SETUP, password: '' });
  const user = userData.users[1];
  assert.deepEqual([user.lock_passwd, 'passwd' in user, 'chpasswd' in userData], [true, false, false]);
  assert.equal(readFileSync(storedFile('cleared'), 'utf8').includes(HASH), false);
  assert.equal((await getCloudInitConfig('cleared')).password, '');
});

test('a name with no VM is VM_NOT_FOUND, and the config in a directory kept from a deleted VM stays', async () => {
  storeWithPassword('gone');
  await assert.rejects(getCloudInitConfig('gone'), { code: 'VM_NOT_FOUND' });
  await assert.rejects(detachCloudInitDisk('gone'), { code: 'VM_NOT_FOUND' });
  assert.equal(JSON.parse(readFileSync(storedFile('gone'), 'utf8')).passwordHash, HASH);
});
