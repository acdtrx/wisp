import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  changedRunnerRecord, maskEnv, newRunnerRecord, normalizeEnv, normalizeFolders, runEnv, runListItem,
} from './runnerRecord.js';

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

test('folders: a name a start\'s part cannot carry is refused', () => {
  for (const name of ['constructor', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString', 'toString', 'valueOf']) {
    assert.throws(() => normalizeFolders([{ name, containerPath: '/a' }]), { code: 'CONFIG_ERROR', message: new RegExp(`Folder "${name}"`) }, name);
  }
  assert.equal(normalizeFolders([{ name: 'constructors', containerPath: '/a' }])[0].name, 'constructors');
});

test('folders: none inside another\'s path, by whole segments, whichever comes first', () => {
  const at = (...paths) => paths.map((containerPath, i) => ({ name: `f${i}`, containerPath }));
  for (const inner of ['/workspace/cache', '/workspace/a/b', '/workspace//cache/']) {
    for (const folders of [at('/workspace', inner), at(inner, '/workspace')]) {
      assert.throws(() => normalizeFolders(folders), (err) => {
        assert.equal(err.code, 'CONFIG_ERROR');
        assert.match(err.message, /"f0"/);
        assert.match(err.message, /"f1"/);
        return true;
      }, `${folders.map((f) => f.containerPath)}`);
    }
  }
  assert.equal(normalizeFolders(at('/work', '/workspace')).length, 2);
  assert.equal(normalizeFolders(at('/a/b', '/a/c')).length, 2);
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

test('a PATCH changes what it gives: folders replaced, env patched as a container\'s, the icon removed by null', () => {
  const record = newRunnerRecord(
    { name: 'r', image: 'busybox', env: { A: { value: '1' }, S: { value: 'x', secret: true } }, folders: [{ name: 'spec', containerPath: '/spec' }], iconId: 'box' },
    { image: 'docker.io/library/busybox:latest', bridge: 'br0' },
  );
  const next = changedRunnerRecord(record, {
    keepRuns: 3, folders: [{ name: 'out', containerPath: '/out/', keep: true }], envPatch: { A: null, S: { secret: true }, B: { value: '2' } }, iconId: null,
  });
  assert.equal(next.keepRuns, 3);
  assert.deepEqual(next.folders, [{ name: 'out', containerPath: '/out', keep: true }]);
  assert.deepEqual(next.env, { S: { value: 'x', secret: true }, B: { value: '2' } });
  assert.equal('iconId' in next, false);
  assert.equal(next.image, record.image);
  assert.deepEqual(record.folders, [{ name: 'spec', containerPath: '/spec', keep: false }], 'the record given is left as it was');
  assert.throws(() => changedRunnerRecord(record, { folders: [{ name: 'a', containerPath: '/a' }, { name: 'a', containerPath: '/b' }] }), { code: 'CONFIG_ERROR' });
  assert.throws(() => changedRunnerRecord(record, { folders: [{ name: 'a', containerPath: '/a' }, { name: 'b', containerPath: '/a/b' }] }), { code: 'CONFIG_ERROR' });
  assert.throws(() => changedRunnerRecord(record, { envPatch: { N: { secret: true } } }), { code: 'CONFIG_ERROR' });
});

test('a run as its runner lists it: a stop asked, its address, and whether it has an output', () => {
  const run = {
    name: 'brave-otter', label: 'build', state: 'running', outcome: null, exitCode: null,
    startedAt: '2026-12-21T10:00:00.000Z', endedAt: null, stopRequestedAt: '2026-12-21T10:01:00.000Z',
    network: { interface: 'br0', mac: '0a:00:00:00:00:01', ip: '10.0.0.5', ip6: null },
    folders: [{ name: 'spec', containerPath: '/spec', keep: false }, { name: 'out', containerPath: '/out', keep: true }],
  };
  assert.deepEqual(runListItem(run), {
    name: 'brave-otter', label: 'build', state: 'running', outcome: null, exitCode: null,
    startedAt: '2026-12-21T10:00:00.000Z', endedAt: null, stopRequestedAt: '2026-12-21T10:01:00.000Z',
    ip: '10.0.0.5',
  });
});
