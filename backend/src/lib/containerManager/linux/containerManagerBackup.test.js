/*
 * A container backup's delete, against a destination on disk.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { deleteContainerBackup } from './containerManagerBackup.js';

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
