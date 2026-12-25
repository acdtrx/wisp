/*
 * A create and a restore as new that fail after they wrote container.json, with
 * containerd's clients faked: it holds the image and refuses the rest. The host
 * has no bridge here (node --test --experimental-test-module-mocks), so nothing
 * of the machine the test runs on decides where the create fails.
 */
import { after, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as networking from '../../networking/index.js';

mock.module(new URL('../../networking/index.js', import.meta.url).href, {
  exports: { ...networking, getDefaultBridge: async () => null },
});

const { containerState } = await import('./containerManagerConnection.js');
const { setContainerManagerConfig } = await import('./containerPaths.js');
const { subscribeContainerConfigWrite } = await import('./containerManagerConfigIo.js');
const { createContainer } = await import('./containerManagerCreate.js');
const { restoreContainerBackup } = await import('./containerManagerBackup.js');

const NOT_FOUND = 5;
const UNKNOWN = 2;
const fails = (code) => (request, metadata, options, answer) => answer(Object.assign(new Error('refused'), { code }));
const refusing = { get: fails(NOT_FOUND), create: fails(UNKNOWN), prepare: fails(UNKNOWN), mounts: fails(NOT_FOUND) };
containerState.clients = {
  images: { get: (request, metadata, options, answer) => answer(null, { image: { target: { digest: 'sha256:00' } } }) },
  containers: refusing,
  snapshots: refusing,
};

const base = mkdtempSync(join(tmpdir(), 'wisp-failed-create-test-'));
after(() => rmSync(base, { recursive: true, force: true }));
const root = join(base, 'containers');
setContainerManagerConfig({ containersPath: root, resolveMount: () => null });

/** Whether each container named still had its container.json when it was announced: what the list then reads. */
const announced = [];
subscribeContainerConfigWrite((name) => { announced.push([name, existsSync(join(root, name, 'container.json'))]); });

beforeEach(() => {
  rmSync(root, { recursive: true, force: true });
  announced.length = 0;
});

test('a create that fails once its container is listed announces it again when its folder is gone', async () => {
  await assert.rejects(createContainer({ name: 'c', image: 'localhost/app:1' }), { code: 'CONTAINERD_ERROR' });
  assert.equal(existsSync(join(root, 'c')), false);
  assert.deepEqual(announced, [['c', true], ['c', false]]);
});

test('so does a restore as new', async () => {
  mkdirSync(join(base, 'c'));
  writeFileSync(join(base, 'c', 'container.json'), JSON.stringify({ name: 'c', image: 'localhost/app:1' }));
  const archivePath = join(base, 'archive.tar.gz');
  execFileSync('tar', ['-czf', archivePath, '-C', base, 'c']);
  // GNU tar's progress options, which macOS's tar refuses: a stand-in first on PATH drops them.
  const bin = join(base, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'tar'), '#!/bin/sh\nexec /usr/bin/env PATH="$REAL_PATH" tar "$1" "$2" "$3" "$4"\n', { mode: 0o755 });
  const { PATH } = process.env;
  Object.assign(process.env, { REAL_PATH: PATH, PATH: `${bin}:${PATH}` });
  try {
    await assert.rejects(restoreContainerBackup({ newName: 'copy', manifest: { name: 'c' }, archivePath }), {
      code: 'BACKUP_RESTORE_FAILED', message: 'Failed to register restored container "copy" in containerd',
    });
  } finally {
    process.env.PATH = PATH;
    delete process.env.REAL_PATH;
  }
  assert.equal(existsSync(join(root, 'copy')), false);
  assert.deepEqual(announced[0], ['copy', true]);
  assert.deepEqual(announced.at(-1), ['copy', false]);
});
