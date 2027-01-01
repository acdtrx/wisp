/*
 * A mount's init, against a container's directory on disk.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { setContainerManagerConfig } from './containerPaths.js';
import { initMountContent } from './containerManagerMountsContent.js';

const root = mkdtempSync(join(tmpdir(), 'wisp-mount-init-test-'));
after(() => rmSync(root, { recursive: true, force: true }));
setContainerManagerConfig({ containersPath: root, resolveMount: () => null });

const files = join(root, 'c', 'files');
mkdirSync(files, { recursive: true });
writeFileSync(join(root, 'c', 'container.json'), JSON.stringify({
  name: 'c',
  mounts: [
    { name: 'site', type: 'directory', containerPath: '/srv' },
    { name: 'conf', type: 'file', containerPath: '/etc/app.conf' },
    { name: 'media', type: 'directory', containerPath: '/media', sourceId: 'nas', subPath: 'films' },
  ],
}));

test('init empties a Local folder and a Local file, and makes a missing one', async () => {
  mkdirSync(join(files, 'site'));
  writeFileSync(join(files, 'site', 'index.html'), 'hello');
  await initMountContent('c', 'site');
  assert.deepEqual(readdirSync(join(files, 'site')), []);

  await initMountContent('c', 'conf');
  assert.equal(readFileSync(join(files, 'conf'), 'utf8'), '');
  writeFileSync(join(files, 'conf'), 'key = value');
  await initMountContent('c', 'conf');
  assert.equal(readFileSync(join(files, 'conf'), 'utf8'), '');
});

test('init refuses a mount on a storage mount and writes nothing under files/', async () => {
  await assert.rejects(initMountContent('c', 'media'), (err) => err.code === 'CONTAINER_MOUNT_TYPE_MISMATCH' && /storage mount/.test(err.message));
  assert.equal(existsSync(join(files, 'media')), false);
});
