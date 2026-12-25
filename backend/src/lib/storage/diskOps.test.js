import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { resizeDisk } from './diskOps.js';

let dir;
before(async () => { dir = await mkdtemp(join(tmpdir(), 'wisp-disk-ops-')); });
after(() => rm(dir, { recursive: true, force: true }));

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
