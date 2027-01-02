/*
 * A create and a restore as new: the MAC each draws, and what one that fails after it
 * wrote container.json leaves. containerd's clients are faked: it holds the image and
 * refuses the rest. The host
 * has no bridge here (node --test --experimental-test-module-mocks), so nothing
 * of the machine the test runs on decides where the create fails.
 */
import { after, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as networking from '../../networking/index.js';

mock.module(new URL('../../networking/index.js', import.meta.url).href, {
  exports: { ...networking, getDefaultBridge: async () => null },
});

/** The next draws of three random bytes, in hex; real ones once it is empty. */
const draws = [];
const { randomBytes } = crypto;
mock.method(crypto, 'randomBytes', (size) => (size === 3 && draws.length > 0 ? Buffer.from(draws.shift(), 'hex') : randomBytes(size)));
syncBuiltinESMExports(); // the named import the manager uses is the stand-in too

const { containerState } = await import('./containerManagerConnection.js');
const { setContainerManagerConfig } = await import('./containerPaths.js');
const { subscribeContainerConfigWrite } = await import('./containerManagerConfigIo.js');
const { assertContainerNameAvailable, createContainer } = await import('./containerManagerCreate.js');
const { planContainerBackupRestore, restoreContainerBackup } = await import('./containerManagerBackup.js');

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
/** The MAC in each container.json as it was last written. */
const macs = new Map();
subscribeContainerConfigWrite((name) => {
  const file = join(root, name, 'container.json');
  announced.push([name, existsSync(file)]);
  if (existsSync(file)) macs.set(name, JSON.parse(readFileSync(file, 'utf8')).network.mac);
});

/** A container's record on disk, holding `mac`. */
function writeRecord(name, mac) {
  mkdirSync(join(root, name), { recursive: true });
  writeFileSync(join(root, name, 'container.json'), JSON.stringify({ name, image: 'localhost/app:1', network: { type: 'bridge', mac } }));
}

beforeEach(() => {
  rmSync(root, { recursive: true, force: true });
  announced.length = 0;
  macs.clear();
  draws.length = 0;
});

test('a create that fails once its container is listed announces it again when its folder is gone', async () => {
  await assert.rejects(createContainer({ name: 'c', image: 'localhost/app:1' }), { code: 'CONTAINERD_ERROR' });
  assert.equal(existsSync(join(root, 'c')), false);
  assert.deepEqual(announced, [['c', true], ['c', false]]);
});

test('a create draws a MAC no other container has, one set by hand in capitals included', async () => {
  writeRecord('a', '52:54:00:00:00:01');
  writeRecord('b', '52:54:00:AB:CD:EF');
  mkdirSync(join(root, 'broken'));
  writeFileSync(join(root, 'broken', 'container.json'), '{');
  draws.push('000001', 'abcdef', '000003');
  await assert.rejects(createContainer({ name: 'c', image: 'localhost/app:1' }));
  assert.equal(macs.get('c'), '52:54:00:00:00:03');
});

test('a restore as new that fails announces its container again too, and draws a MAC no other container has', async () => {
  writeRecord('other', '52:54:00:00:00:01');
  draws.push('000001', '000002');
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
    await assert.rejects(restoreContainerBackup({ newName: 'copy', sourceName: 'c', archivePath }), {
      code: 'BACKUP_RESTORE_FAILED', message: 'Failed to register restored container "copy" in containerd',
    });
  } finally {
    process.env.PATH = PATH;
    delete process.env.REAL_PATH;
  }
  assert.equal(existsSync(join(root, 'copy')), false);
  assert.equal(macs.get('copy'), '52:54:00:00:00:02');
  assert.deepEqual(announced[0], ['copy', true]);
  assert.deepEqual(announced.at(-1), ['copy', false]);
});

test('the refusal of a taken name says what holds it: a container, a broken one to delete first, a directory a delete left', async () => {
  writeRecord('web', '52:54:00:00:00:01');
  mkdirSync(join(root, 'hurt'));
  writeFileSync(join(root, 'hurt', 'container.json'), '{');
  mkdirSync(join(root, 'kept', 'files'), { recursive: true });
  const refusal = {
    web: /^Container "web" already exists$/,
    hurt: /^Container "hurt" exists and its record cannot be read: delete it first/,
  };
  const leftover = { kept: /^Container directory for "kept" already exists$/ };
  const held = { ...refusing, get: (request, metadata, options, answer) => answer(null, { container: { id: request.id } }) };
  // Without the container in containerd, and with it.
  for (const [client, refusals] of [[refusing, { ...refusal, ...leftover }], [held, refusal]]) {
    containerState.clients.containers = client;
    try {
      for (const [name, message] of Object.entries(refusals)) {
        const taken = { code: 'CONTAINER_EXISTS', message };
        await assert.rejects(assertContainerNameAvailable(name), taken);
        await assert.rejects(createContainer({ name, image: 'localhost/app:1' }), taken);
        await assert.rejects(planContainerBackupRestore(join(base, 'no-backup'), name), taken);
      }
    } finally {
      containerState.clients.containers = refusing;
    }
  }
  await assertContainerNameAvailable('free');
});
