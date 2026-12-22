import { test } from 'node:test';
import assert from 'node:assert/strict';

import { oneOffTaskSpec } from './containerManagerOneOffTask.js';

const OPTS = {
  id: 'run-1', command: null, env: { A: 'b' }, hostname: 'brave-otter', cpuLimit: null, memoryLimitMiB: null,
  binds: [{ name: 'work', source: '/host/work', containerPath: '/work' }],
};
const specFor = (WorkingDir) => oneOffTaskSpec(OPTS, { config: { Cmd: ['sh'], WorkingDir } }, '/etc/resolv.conf');

test('a one-off task starts in the image\'s working directory, cleaned: runc makes no segment before a ".."', () => {
  const cleaned = {
    '/work/x/y/../../app': '/work/app',
    '/work/x/y/../..': '/work',
    '/work/x/y/../../../etc': '/etc',
    '/work//./app': '/work/app',
    '/work/app': '/work/app',
    '/../..': '/',
  };
  for (const [raw, cwd] of Object.entries(cleaned)) assert.equal(specFor(raw).process.cwd, cwd, raw);
  assert.equal(specFor(undefined).process.cwd, '/');
});

test('a one-off task\'s spec has its hostname, its env and its binds', () => {
  const spec = specFor('/work');
  assert.equal(spec.hostname, 'brave-otter');
  assert.ok(spec.process.env.includes('A=b'));
  const bind = spec.mounts.find((m) => m.destination === '/work');
  assert.equal(bind.source, '/host/work');
});
