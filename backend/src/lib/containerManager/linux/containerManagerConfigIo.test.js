/*
 * The one read of a container.json: its three answers besides the config itself.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { isContainerRecordUnreadable } from '../containerManagerShared.js';
import { readContainerConfigFile } from './containerManagerConfigIo.js';

const root = mkdtempSync(path.join(tmpdir(), 'wisp-config-read-'));
after(() => rmSync(root, { recursive: true, force: true }));

const file = (name, text) => {
  const p = path.join(root, name);
  writeFileSync(p, text);
  return p;
};
const code = async (p) => readContainerConfigFile(p, 'c').then(() => 'read', (err) => err.code);

test('a config that is a JSON object is read', async () => {
  assert.deepEqual(await readContainerConfigFile(file('ok.json', '{"name":"c","mounts":[]}'), 'c'), { name: 'c', mounts: [] });
});

test('a missing file, or a missing directory, is CONTAINER_NOT_FOUND', async () => {
  assert.equal(await code(path.join(root, 'none.json')), 'CONTAINER_NOT_FOUND');
  assert.equal(await code(path.join(root, 'ok.json', 'container.json')), 'CONTAINER_NOT_FOUND');
});

test('a file that cannot be read is INTERNAL_ERROR', async () => {
  const dir = path.join(root, 'is-a-dir.json');
  mkdirSync(dir);
  assert.equal(await code(dir), 'INTERNAL_ERROR');
});

test('a file that is not a JSON object is PARSE_ERROR', async () => {
  for (const [name, text] of [['cut.json', '{"name":"c",'], ['null.json', 'null'], ['list.json', '[]'], ['num.json', '3']]) {
    assert.equal(await code(file(name, text)), 'PARSE_ERROR', name);
  }
});

test('a record that is there and cannot be read says why, without its path and without a word of its content', async () => {
  const broken = async (p) => readContainerConfigFile(p, 'c').then(assert.fail, (err) => {
    assert.equal(isContainerRecordUnreadable(err), true);
    return [err.message, err.raw];
  });
  const closed = file('closed.json', '{}');
  chmodSync(closed, 0o000);
  if (process.getuid() !== 0) assert.deepEqual(await broken(closed), ['Cannot read the configuration of container "c"', 'permission denied (EACCES)']);
  // The parser quotes what it cannot place; where it places, it says so.
  assert.deepEqual(await broken(file('quoted.json', 'TOKEN "hunter2"')), ['The configuration of container "c" is not valid JSON', undefined]);
  assert.deepEqual(await broken(file('placed.json', '{\n  "TOKEN": "hunter2",\n}')), ['The configuration of container "c" is not valid JSON', 'line 3 column 1']);
  const missing = await readContainerConfigFile(path.join(root, 'none.json'), 'c').catch((err) => err);
  assert.equal(isContainerRecordUnreadable(missing), false);
});
