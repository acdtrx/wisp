import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { makeDiskImageGroupWritable } from './fileModes.js';

let dir;
before(async () => { dir = await mkdtemp(join(tmpdir(), 'wisp-file-modes-')); });
after(() => rm(dir, { recursive: true, force: true }));

const modeOf = async (path) => (await stat(path)).mode & 0o7777;

test("a disk image of Wisp's own becomes 0660, from a wider or a narrower mode", async () => {
  for (const mode of [0o644, 0o600]) {
    const image = join(dir, `own-${mode}.qcow2`);
    await writeFile(image, 'image');
    await chmod(image, mode);
    await makeDiskImageGroupWritable(image);
    assert.equal(await modeOf(image), 0o660);
  }
});

test("another user's image keeps its mode", { skip: process.getuid() === 0 }, async () => {
  const before = await modeOf('/etc/hosts');
  await makeDiskImageGroupWritable('/etc/hosts');
  assert.equal(await modeOf('/etc/hosts'), before);
});
