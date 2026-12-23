/*
 * The seed a VM's cloud-init config builds, with the seed tool stood in for: its fake
 * keeps the user-data it is given and leaves an empty ISO. vmManager is mocked, the VMs'
 * folder is a temporary one (WISP_CONFIG_PATH, set before the settings module loads).
 */
import { after, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import * as childProcess from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { load as yamlLoad } from 'js-yaml';

const dir = mkdtempSync(path.join(tmpdir(), 'wisp-cloud-init-test-'));
process.env.WISP_CONFIG_PATH = path.join(dir, 'wisp-config.json');
writeFileSync(process.env.WISP_CONFIG_PATH, JSON.stringify({ vmsPath: path.join(dir, 'vms') }));

/** The user-data of the last seed built. */
let userData;

mock.module('node:child_process', {
  exports: {
    ...childProcess,
    execFile: (_tool, [isoPath, userDataPath], _options, done) => {
      userData = yamlLoad(readFileSync(userDataPath, 'utf8'));
      writeFileSync(isoPath, '');
      done(null, '', '');
    },
  },
});
mock.module(new URL('./vmManager/index.js', import.meta.url).href, {
  exports: {
    attachISO: async () => {},
    ejectISO: async () => {},
    getVMXML: async () => '<domain/>',
    parseVMFromXML: () => ({ nics: [{ mac: '52:54:00:00:00:01' }] }),
  },
});

const { updateCloudInit } = await import('./cloudInit.js');

after(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => { userData = undefined; });

const SETUP = { enabled: true, username: 'alex', installQemuGuestAgent: false, installAvahiDaemon: false };

test('the option that installs avahi also sets publish-aaaa-on-ipv4=no and restarts it, in that order', async () => {
  await updateCloudInit('web', { ...SETUP, installAvahiDaemon: true });
  assert.deepEqual(userData.packages, ['avahi-daemon']);
  const [edit, restart] = userData.runcmd;
  assert.equal(edit[0], 'sed');
  assert.ok(edit.includes('/^\\[publish\\]/a publish-aaaa-on-ipv4=no'));
  assert.equal(edit.at(-1), '/etc/avahi/avahi-daemon.conf');
  assert.deepEqual(restart, ['systemctl', 'try-restart', 'avahi-daemon']);
});

test('a setup without avahi leaves its config alone', async () => {
  await updateCloudInit('web', SETUP);
  assert.equal('packages' in userData, false);
  assert.equal('runcmd' in userData, false);
});
