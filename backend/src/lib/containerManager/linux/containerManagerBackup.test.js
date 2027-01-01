/*
 * A container backup's list and delete, against a destination on disk.
 */
import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { deleteContainerBackup, listContainerBackups } from './containerManagerBackup.js';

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

test('a caller that lists again with the manifests it has gets what is there now, and only a new manifest is read', async () => {
  const at = { id: 'local', path: join(dest, 'again'), label: 'Local' };
  const write = (name, timestamp) => {
    const dir = join(at.path, 'containers', name, timestamp);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ type: 'container', workloadId: `id-${name}`, origin: 'scheduled' }));
    return dir;
  };
  const old = write('a', '2026-11-01T00-00-00');
  write('b', '2026-11-01T00-00-00');
  mkdirSync(join(at.path, 'containers', 'b', '2026-11-03T00-00-00')); // being made: no manifest yet
  const readFile = fsPromises.readFile;
  const reads = [];
  const counting = mock.method(fsPromises, 'readFile', async (path, ...rest) => {
    const content = await readFile(path, ...rest);
    reads.push(path);
    return content;
  });
  syncBuiltinESMExports();
  try {
    const manifests = new Map();
    const listed = async () => (await listContainerBackups([at], manifests)).map((b) => `${b.name} ${b.timestamp} ${b.workloadId} ${b.origin}`);
    assert.deepEqual(await listed(), ['a 2026-11-01T00-00-00 id-a scheduled', 'b 2026-11-01T00-00-00 id-b scheduled']);
    assert.equal(reads.length, 2);
    await deleteContainerBackup(old, [at.path]);
    write('a', '2026-11-02T00-00-00');
    write('b', '2026-11-03T00-00-00');
    assert.deepEqual(await listed(), ['a 2026-11-02T00-00-00 id-a scheduled', 'b 2026-11-03T00-00-00 id-b scheduled', 'b 2026-11-01T00-00-00 id-b scheduled']);
    assert.equal(reads.length, 4);
  } finally {
    counting.mock.restore();
    syncBuiltinESMExports();
  }
});
