import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { makeDiskImageGroupWritable, resizeDisk } from './diskOps.js';

let dir;
before(async () => { dir = await mkdtemp(join(tmpdir(), 'wisp-disk-ops-')); });
after(() => rm(dir, { recursive: true, force: true }));

const modeOf = async (path) => (await stat(path)).mode & 0o7777;

// Root writes any file, whatever its mode.
const asRoot = process.getuid() === 0;

test('resizing an image Wisp cannot write is refused as that', { skip: asRoot }, async () => {
  const image = join(dir, 'readonly.qcow2');
  await writeFile(image, 'image');
  await chmod(image, 0o444);
  await assert.rejects(resizeDisk(image, 64, { format: 'qcow2' }), {
    code: 'DISK_NOT_WRITABLE', message: `Wisp cannot write the disk image ${image}`, raw: /EACCES/,
  });
});

test('resizing an image that is not there is refused as not found', async () => {
  const image = join(dir, 'gone.qcow2');
  await assert.rejects(resizeDisk(image, 64, { format: 'qcow2' }), {
    code: 'DISK_NOT_FOUND', message: `Disk image not found: ${image}`,
  });
});

test("a disk image of Wisp's own becomes 0660, from a wider or a narrower mode", async () => {
  for (const mode of [0o644, 0o600]) {
    const image = join(dir, `own-${mode}.qcow2`);
    await writeFile(image, 'image');
    await chmod(image, mode);
    await makeDiskImageGroupWritable(image);
    assert.equal(await modeOf(image), 0o660);
  }
});

test("another user's image keeps its mode", { skip: asRoot }, async () => {
  const before = await modeOf('/etc/hosts');
  await makeDiskImageGroupWritable('/etc/hosts');
  assert.equal(await modeOf('/etc/hosts'), before);
});
