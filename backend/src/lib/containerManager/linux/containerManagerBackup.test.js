/*
 * A container backup's delete, and the name a restore in place acts on, against a
 * destination on disk.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { setContainerManagerConfig } from './containerPaths.js';
import { deleteContainerBackup, restoreContainerBackupInPlace } from './containerManagerBackup.js';

const dest = mkdtempSync(join(tmpdir(), 'wisp-container-backup-test-'));
after(() => rmSync(dest, { recursive: true, force: true }));

test('deleting a container\'s last backup removes its folder; one that still holds a backup stays', async () => {
  const folder = join(dest, 'containers', 'c');
  mkdirSync(join(folder, '2026-11-01T00-00-00'), { recursive: true });
  mkdirSync(join(folder, '2026-11-02T00-00-00'), { recursive: true });
  writeFileSync(join(folder, '2026-11-02T00-00-00', 'manifest.json'), '{}');

  await deleteContainerBackup(join(folder, '2026-11-01T00-00-00'), [dest]);
  assert.equal(existsSync(join(folder, '2026-11-02T00-00-00')), true);

  await deleteContainerBackup(join(folder, '2026-11-02T00-00-00'), [dest]);
  assert.equal(existsSync(folder), false);
  assert.equal(existsSync(join(dest, 'containers')), true);
});

test('a restore in place refuses a backup whose manifest names another container, and touches neither', async () => {
  const root = join(dest, 'live');
  setContainerManagerConfig({ containersPath: root, resolveMount: () => null });
  for (const name of ['web', 'db']) {
    mkdirSync(join(root, name), { recursive: true });
    writeFileSync(join(root, name, 'container.json'), JSON.stringify({ name, image: 'nginx' }));
  }
  const backup = join(dest, 'containers', 'web', '2026-11-03T00-00-00');
  mkdirSync(backup, { recursive: true });
  writeFileSync(join(backup, 'manifest.json'), JSON.stringify({ type: 'container', name: 'db' }));
  writeFileSync(join(backup, 'data.tar.gz'), '');

  await assert.rejects(
    restoreContainerBackupInPlace('web', backup),
    (err) => err.code === 'BACKUP_INVALID' && /names container "db", not "web"/.test(err.message),
  );
  for (const name of ['web', 'db']) {
    assert.deepEqual(JSON.parse(readFileSync(join(root, name, 'container.json'), 'utf8')), { name, image: 'nginx' });
  }
});
