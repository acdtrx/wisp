/*
 * The runner routes' access and refusals (docs/specs/API-RUNNERS.md, AUTH.md):
 * with lib/runnerOperations.js and lib/runners mocked (node --test
 * --experimental-test-module-mocks), a `read` token reads runners, a run's
 * record and its log and is refused a start; an `agent` token starts a run and
 * creates a runner, but not with a bridge of its choice; names that break
 * their rules are refused before anything runs.
 */
import { after, before, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import Fastify from 'fastify';

import { JOB_KIND } from '../../../shared/wireNames.js';

const READ_TOKEN = 'wisp_read_runner-test-read-token';
const AGENT_TOKEN = 'wisp_agent_runner-test-agent-token';
const ADMIN_TOKEN = 'wisp_admin_runner-test-admin-token';

const dir = mkdtempSync(path.join(tmpdir(), 'wisp-runner-routes-test-'));
const tokenEntry = (id, scope, token) => ({
  id, label: id, scope, tokenHash: createHash('sha256').update(token).digest('hex'), createdAt: '2026-01-01T00:00:00.000Z',
});
writeFileSync(path.join(dir, 'wisp-config.json'), JSON.stringify({
  apiTokens: [tokenEntry('read', 'read', READ_TOKEN), tokenEntry('agent', 'agent', AGENT_TOKEN), tokenEntry('admin', 'admin', ADMIN_TOKEN)],
}));
process.env.WISP_CONFIG_PATH = path.join(dir, 'wisp-config.json');

const calls = [];
const record = (name) => async (...args) => { calls.push([name, ...args]); return name === 'startRunnerRun' ? { name: 'brave-otter' } : { jobId: 'j', kind: JOB_KIND.RUNNER_CREATE, title: 't', subject: { type: 'runner', name: 'hello' } }; };
mock.module(new URL('../lib/runnerOperations.js', import.meta.url).href, {
  exports: { startRunnerCreateJob: record('startRunnerCreateJob'), startRunnerRun: record('startRunnerRun') },
});

const RUN = {
  name: 'brave-otter', label: null, state: 'ended', outcome: 'exited', exitCode: 3, error: null,
  startedAt: '2026-12-21T10:00:00.000Z', endedAt: '2026-12-21T10:00:01.000Z', stopRequestedAt: null,
  image: 'docker.io/library/busybox:latest', imageDigest: 'sha256:abc', command: null, cpuLimit: null, memoryLimitMiB: null,
  folders: [], env: { A: 'b' }, input: null, network: { interface: 'br0', mac: '0a:00:00:00:00:01', ip: '10.0.0.5', ip6: null },
  mdnsHostname: null, usage: { cpuSeconds: 0.01, memoryPeakBytes: 1000, oomKills: 0 }, outputFetchedAt: null,
};
mock.module(new URL('../lib/runners/index.js', import.meta.url).href, {
  exports: {
    listRunners: async () => [{ name: 'hello', type: 'runner', image: RUN.image, iconId: null, runsOn: 0, lastRun: null }],
    getRunnerDetail: async () => { throw Object.assign(new Error('unused'), { code: 'INTERNAL_ERROR' }); },
    getRunDetail: async () => ({ ...RUN, runner: 'hello', logSizeBytes: 3 }),
    readRunLogHistory: async () => ({ lines: [], offset: 0 }),
    followRunLog: () => ({ stop() {} }),
    runLogReadStream: () => Readable.from(['hi\n']),
    subscribeRunnersChange: () => () => {},
    subscribeRunnerChange: () => () => {},
  },
});

let app;

before(async () => {
  const { buildApp } = await import('../app.js');
  ({ app } = await buildApp(Fastify({ logger: { level: 'silent' } }).log));
});

after(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => { calls.length = 0; });

const as = (token) => ({ authorization: `Bearer ${token}` });

test('a read token lists runners and reads a run\'s record and its log', async () => {
  const list = await app.inject({ method: 'GET', url: '/api/runners', headers: as(READ_TOKEN) });
  assert.equal(list.statusCode, 200);
  assert.equal(list.json()[0].name, 'hello');
  const run = await app.inject({ method: 'GET', url: '/api/runners/hello/runs/brave-otter', headers: as(READ_TOKEN) });
  assert.equal(run.statusCode, 200);
  assert.equal(run.json().exitCode, 3);
  assert.deepEqual(run.json().env, { A: 'b' });
  assert.equal(run.json().runner, 'hello');
  const log = await app.inject({ method: 'GET', url: '/api/runners/hello/runs/brave-otter/log', headers: as(READ_TOKEN) });
  assert.equal(log.statusCode, 200);
  assert.equal(log.body, 'hi\n');
  assert.match(log.headers['content-disposition'], /hello-brave-otter\.log/);
});

test('a read token is refused a start with 403 SCOPE_INSUFFICIENT; an agent token starts one', async () => {
  const refused = await app.inject({ method: 'POST', url: '/api/runners/hello/runs', headers: as(READ_TOKEN), payload: {} });
  assert.equal(refused.statusCode, 403);
  assert.equal(refused.json().error, 'SCOPE_INSUFFICIENT');
  assert.equal(calls.length, 0);
  const started = await app.inject({ method: 'POST', url: '/api/runners/hello/runs', headers: as(AGENT_TOKEN), payload: { label: 'x', env: { A: 'b' } } });
  assert.equal(started.statusCode, 201);
  assert.deepEqual(started.json(), { name: 'brave-otter' });
  assert.deepEqual(calls[0].slice(1), [{ name: 'hello', label: 'x', env: { A: 'b' } }]);
  // No body at all starts a run with neither.
  const bare = await app.inject({ method: 'POST', url: '/api/runners/hello/runs', headers: as(AGENT_TOKEN) });
  assert.equal(bare.statusCode, 201);
});

test('an agent token creates a runner, and is refused network in a create', async () => {
  const body = { name: 'hello', image: 'busybox' };
  const ok = await app.inject({ method: 'POST', url: '/api/runners', headers: as(AGENT_TOKEN), payload: body });
  assert.equal(ok.statusCode, 202);
  const refused = await app.inject({ method: 'POST', url: '/api/runners', headers: as(AGENT_TOKEN), payload: { ...body, network: { interface: 'br1' } } });
  assert.equal(refused.statusCode, 403);
  assert.equal(refused.json().error, 'SCOPE_INSUFFICIENT');
  const admin = await app.inject({ method: 'POST', url: '/api/runners', headers: as(ADMIN_TOKEN), payload: { ...body, network: { interface: 'br1' } } });
  assert.equal(admin.statusCode, 202);
  const readOnly = await app.inject({ method: 'POST', url: '/api/runners', headers: as(READ_TOKEN), payload: body });
  assert.equal(readOnly.statusCode, 403);
});

test('a name that breaks its rules is 400 before anything runs', async () => {
  for (const url of ['/api/runners/hello/runs/Brave', '/api/runners/hello/runs/brave_otter', `/api/runners/${'x'.repeat(41)}`]) {
    const res = await app.inject({ method: 'GET', url, headers: as(READ_TOKEN) });
    assert.equal(res.statusCode, 400, url);
    assert.equal(res.json().error, 'VALIDATION_FAILED', url);
  }
  const create = await app.inject({ method: 'POST', url: '/api/runners', headers: as(AGENT_TOKEN), payload: { name: '.x', image: 'busybox' } });
  assert.equal(create.statusCode, 400);
  const label = await app.inject({ method: 'POST', url: '/api/runners/hello/runs', headers: as(AGENT_TOKEN), payload: { label: 'x'.repeat(201) } });
  assert.equal(label.statusCode, 400);
  const folders = await app.inject({
    method: 'POST', url: '/api/runners', headers: as(AGENT_TOKEN),
    payload: { name: 'h', image: 'busybox', folders: [{ name: 'a/b', containerPath: '/a' }] },
  });
  assert.equal(folders.statusCode, 400);
  assert.equal(calls.length, 0);
});
