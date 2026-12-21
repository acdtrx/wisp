import { test } from 'node:test';
import assert from 'node:assert/strict';

import { maskEnv, newRunnerRecord, normalizeEnv, normalizeFolders, runEnv } from './runnerRecord.js';

test('folders: each name and each path once, a path absolute without . or ..', () => {
  assert.deepEqual(normalizeFolders([
    { name: 'spec', containerPath: '/spec/' },
    { name: 'output', containerPath: '/output', keep: true },
  ]), [
    { name: 'spec', containerPath: '/spec', keep: false },
    { name: 'output', containerPath: '/output', keep: true },
  ]);
  assert.throws(() => normalizeFolders([{ name: 'a', containerPath: '/a' }, { name: 'a', containerPath: '/b' }]), { code: 'CONFIG_ERROR' });
  assert.throws(() => normalizeFolders([{ name: 'a', containerPath: '/a' }, { name: 'b', containerPath: '/a/' }]), { code: 'CONFIG_ERROR' });
  assert.throws(() => normalizeFolders([{ name: 'a', containerPath: '/a/../etc' }]), { code: 'CONFIG_ERROR' });
  assert.throws(() => normalizeFolders([{ name: 'a', containerPath: '//' }]), { code: 'CONFIG_ERROR' });
});

test('env: stored in a container\'s shape, a secret with its value; masked as the API shows it', () => {
  const env = normalizeEnv({ A: { value: 'b' }, ' KEY ': { value: 's3cret', secret: true } });
  assert.deepEqual(env, { A: { value: 'b' }, KEY: { value: 's3cret', secret: true } });
  assert.deepEqual(maskEnv(env), { A: { value: 'b' }, KEY: { value: null, secret: true, isSet: true } });
  assert.throws(() => normalizeEnv({ A: { secret: true } }), { code: 'CONFIG_ERROR' });
  assert.throws(() => normalizeEnv({ A: { value: 'x' }, ' A': { value: 'y' } }), { code: 'CONFIG_ERROR' });
});

test('a new runner gets the spec\'s defaults', () => {
  const record = newRunnerRecord({ name: 'hello', image: 'busybox' }, { image: 'docker.io/library/busybox:latest', bridge: 'br0' });
  assert.equal(record.stopGraceSeconds, 10);
  assert.equal(record.keepRuns, 20);
  assert.equal(record.command, null);
  assert.deepEqual(record.folders, []);
  assert.deepEqual(record.network, { interface: 'br0' });
  assert.equal(record.image, 'docker.io/library/busybox:latest');
  assert.equal('iconId' in record, false);
});

test('a run\'s process env is the runner\'s with the start\'s over it', () => {
  assert.deepEqual(runEnv({ A: { value: '1' }, B: { value: '2', secret: true } }, { B: '3', C: '4' }), { A: '1', B: '3', C: '4' });
});
