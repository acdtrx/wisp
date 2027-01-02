/*
 * The runner routes' access and refusals (docs/specs/API-RUNNERS.md, AUTH.md):
 * with lib/runnerOperations.js and lib/runners mocked (node --test
 * --experimental-test-module-mocks), a `read` token reads runners, a run's
 * record and its log and is refused a start; an `agent` token starts a run and
 * creates a runner, but not with a bridge of its choice; names that break
 * their rules are refused before anything runs. A run's stats stream ends with
 * the run.
 */
import { after, before, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';

import Fastify from 'fastify';

import { JOB_KIND } from '../../../shared/wireNames.js';
import { createAppError } from '../lib/appErrors.js';
import { asRecordUnreadable } from '../lib/base/index.js';
import { logFileReadStream } from '../lib/containerManager/index.js';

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
const received = [];
const record = (name) => async (...args) => {
  calls.push([name, ...args]);
  if (name !== 'startRunnerRun') return { jobId: 'j', kind: JOB_KIND.RUNNER_CREATE, title: 't', subject: { type: 'runner', name: 'hello' } };
  const { receive } = args[0];
  if (receive) {
    const parts = [];
    const start = await receive(async (name, stream) => { parts.push({ name, content: await text(stream) }); });
    received.push({ ...start, parts });
  }
  return { name: 'brave-otter' };
};
mock.module(new URL('../lib/runnerOperations.js', import.meta.url).href, {
  exports: {
    startRunnerCreateJob: record('startRunnerCreateJob'), startRunnerRun: record('startRunnerRun'),
    startRunnerDeleteJob: record('startRunnerDeleteJob'), stopRunnerRun: record('stopRunnerRun'),
    editRunner: record('editRunner'), startRunnerImageUpdateJob: record('startRunnerImageUpdateJob'),
  },
});

const RUN = {
  name: 'brave-otter', label: null, state: 'ended', outcome: 'exited', exitCode: 3, error: null,
  startedAt: '2026-12-21T10:00:00.000Z', endedAt: '2026-12-21T10:00:01.000Z', stopRequestedAt: null,
  image: 'docker.io/library/busybox:latest', imageDigest: 'sha256:abc', command: null, cpuLimit: null, memoryLimitMiB: null,
  folders: [{ name: 'output', containerPath: '/output', keep: true, fetchedAt: '2026-12-21T11:00:00.000Z' }], env: { A: 'b' }, input: [{ name: 'spec', sizeBytes: 7 }], network: { interface: 'br0', mac: '0a:00:00:00:00:01', ip: '10.0.0.5', ip6: null },
  mdnsHostname: null, usage: { cpuSeconds: 0.01, memoryPeakBytes: 1000, oomKills: 0 },
};
/** What each stats sample answers, in turn (the last one again once they run out). */
let samples = [];
let sampled = 0;
mock.module(new URL('../lib/runners/index.js', import.meta.url).href, {
  exports: {
    INPUT_MAX_PARTS: 100,
    sampleRunStats: async () => {
      const sample = samples[Math.min(sampled, samples.length - 1)];
      sampled += 1;
      if (sample instanceof Error) throw sample;
      return sample;
    },
    listRunners: async () => [{ name: 'hello', type: 'runner', image: RUN.image, iconId: null, runsOn: 0, lastRun: null }],
    getRunnerDetail: async () => { throw Object.assign(new Error('unused'), { code: 'INTERNAL_ERROR' }); },
    getRunDetail: async () => ({ ...RUN, runner: 'hello', logSizeBytes: 3 }),
    readRunLogHistory: async () => ({ lines: [], offset: 0 }),
    followRunLog: () => ({ stop() {} }),
    runLogReadStream: () => logStream(),
    openRunFile: async (...args) => ({ stream: Readable.from([args.join('|')]), size: Buffer.byteLength(args.join('|')), fileName: args[3].split('/').at(-1) }),
    openRunFolder: async (...args) => ({ stream: folderStream(), markFetched: async () => { fetched.push(args); } }),
    assertNoRunnerUsesImage: async () => {},
    readRunLogTail: async () => [],
    listRunnersForOverview: async () => [],
    countRunsOn: () => 0,
    subscribeRunnersChange: () => () => {},
    subscribeRunnerChange: () => () => {},
    subscribeRunnerImageChange: () => () => {},
    readRunnerImageUsers: async () => () => [],
    listRunnersOnBridge: async () => [],
  },
});

/** What the log's download sends. */
let logStream = () => Readable.from(['hi\n']);
/** The archive a folder's fetch sends. */
let folderStream = () => Readable.from(['ARCHIVE']);
/** Each folder a fetch was recorded for: [runner, run, folder]. */
const fetched = [];

let app;

before(async () => {
  const { buildApp } = await import('../app.js');
  ({ app } = await buildApp(Fastify({ logger: { level: 'silent' } }).log));
});

after(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => { calls.length = 0; received.length = 0; });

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
  assert.deepEqual(run.json().input, [{ name: 'spec', sizeBytes: 7 }]);
  assert.deepEqual(run.json().folders, RUN.folders);
  const log = await app.inject({ method: 'GET', url: '/api/runners/hello/runs/brave-otter/log', headers: as(READ_TOKEN) });
  assert.equal(log.statusCode, 200);
  assert.equal(log.body, 'hi\n');
  assert.match(log.headers['content-disposition'], /hello-brave-otter\.log/);
});

test('a download of a log that cannot be read answers the coded error, not a file', async (t) => {
  const whole = logStream;
  t.after(() => { logStream = whole; });
  logStream = () => logFileReadStream(dir, 'log of run "brave-otter" of "hello"');
  const log = await app.inject({ method: 'GET', url: '/api/runners/hello/runs/brave-otter/log', headers: as(READ_TOKEN) });
  assert.equal(log.statusCode, 500);
  assert.equal(log.json().error, 'LOG_READ_FAILED');
  assert.match(log.json().detail, /^Failed to read the log of run "brave-otter" of "hello": EISDIR/);
  assert.equal(log.headers['content-disposition'], undefined);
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

/** A multipart body of parts, in order: [name, value] text parts, [name, value, filename] file parts. */
function multipart(parts) {
  const boundary = 'wispboundary';
  const chunks = parts.map(([name, value, filename]) => (filename
    ? `--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\nContent-Type: application/gzip\r\n\r\n${value}\r\n`
    : `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  return { payload: `${chunks.join('')}--${boundary}--\r\n`, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

const start = (parts) => {
  const { payload, headers } = multipart(parts);
  return app.inject({ method: 'POST', url: '/api/runners/hello/runs', headers: { ...as(AGENT_TOKEN), ...headers }, payload });
};

test('a multipart start gives the operation its label, its env and each file part, in the order sent', async () => {
  const res = await start([['label', 'nightly'], ['env', '{"A":"b"}'], ['spec', 'ARCHIVE', 'in.tar.gz'], ['spec/a b/é.json', 'ANOTHER', 'x'], ['spec', '', 'x']]);
  assert.equal(res.statusCode, 201, res.body);
  assert.deepEqual(received, [{
    label: 'nightly', env: { A: 'b' }, parts: [
      { name: 'spec', content: 'ARCHIVE' }, { name: 'spec/a b/é.json', content: 'ANOTHER' }, { name: 'spec', content: '' },
    ],
  }]);
  const bare = await start([['label', 'no input']]);
  assert.equal(bare.statusCode, 201);
  assert.deepEqual(received[1], { label: 'no input', env: undefined, parts: [] });
});

test('a multipart start takes 100 file parts, and refuses 101 with PAYLOAD_TOO_LARGE', async () => {
  const some = (n) => Array.from({ length: n }, () => ['spec', 'A', 'x']);
  assert.equal((await start(some(100))).statusCode, 201);
  assert.equal(received[0].parts.length, 100);
  const refused = await start(some(101));
  assert.equal(refused.statusCode, 413);
  assert.equal(refused.json().error, 'PAYLOAD_TOO_LARGE');
  assert.match(refused.json().detail, /at most 100 file parts/);
  assert.equal(received.length, 1);
});

test('a multipart start refuses a text part after a file, an unknown text part, a long label and an env that is not an object', async () => {
  const cases = [
    [['spec', 'A', 'in.tar.gz'], ['label', 'late']],
    [['other', 'x'], ['spec', 'A', 'in.tar.gz']],
    [['spec', 'A', 'in.tar.gz'], ['spec', 'sent as text']],
    [['label', 'x'.repeat(201)], ['spec', 'A', 'in.tar.gz']],
    [['env', 'not json'], ['spec', 'A', 'in.tar.gz']],
    [['env', '{"A":1}'], ['spec', 'A', 'in.tar.gz']],
  ];
  for (const parts of cases) {
    const res = await start(parts);
    assert.equal(res.statusCode, 400, `${JSON.stringify(parts).slice(0, 80)} ${res.body}`);
    assert.equal(res.json().error, 'VALIDATION_FAILED', JSON.stringify(parts).slice(0, 80));
  }
  assert.equal(received.length, 0);
});

test('a stop and a kill take an agent token; a delete, an admin one', async () => {
  for (const [action, kill] of [['stop', false], ['kill', true]]) {
    const url = `/api/runners/hello/runs/brave-otter/${action}`;
    assert.equal((await app.inject({ method: 'POST', url, headers: as(READ_TOKEN) })).statusCode, 403);
    const res = await app.inject({ method: 'POST', url, headers: as(AGENT_TOKEN) });
    assert.equal(res.statusCode, 204);
    assert.deepEqual(calls.at(-1), ['stopRunnerRun', { name: 'hello', run: 'brave-otter', kill }]);
  }
  const refused = await app.inject({ method: 'DELETE', url: '/api/runners/hello', headers: as(AGENT_TOKEN) });
  assert.equal(refused.statusCode, 403);
  assert.equal(refused.json().error, 'SCOPE_INSUFFICIENT');
  const deleted = await app.inject({ method: 'DELETE', url: '/api/runners/hello', headers: as(ADMIN_TOKEN) });
  assert.equal(deleted.statusCode, 202);
  assert.equal(calls.at(-1)[0], 'startRunnerDeleteJob');
});

test('a PATCH takes the settings it lists, never name or image, and network only from an admin', async () => {
  const patch = (headers, payload) => app.inject({ method: 'PATCH', url: '/api/runners/hello', headers, payload });
  assert.equal((await patch(as(AGENT_TOKEN), { keepRuns: 3, envPatch: { A: null, B: { value: 'x' } } })).statusCode, 204);
  assert.deepEqual(calls.at(-1), ['editRunner', { name: 'hello', changes: { keepRuns: 3, envPatch: { A: null, B: { value: 'x' } } } }]);
  for (const body of [{ name: 'other' }, { image: 'busybox' }, {}]) {
    assert.equal((await patch(as(AGENT_TOKEN), body)).statusCode, 400, JSON.stringify(body));
  }
  assert.equal((await patch(as(AGENT_TOKEN), { network: { interface: 'br1' } })).statusCode, 403);
  assert.equal((await patch(as(ADMIN_TOKEN), { network: { interface: 'br1' } })).statusCode, 204);
  assert.equal((await patch(as(READ_TOKEN), { keepRuns: 3 })).statusCode, 403);
  const update = await app.inject({ method: 'POST', url: '/api/runners/hello/image-update', headers: as(AGENT_TOKEN), payload: { image: 'busybox:1.37' } });
  assert.equal(update.statusCode, 202);
  assert.equal(calls.at(-1)[0], 'startRunnerImageUpdateJob');
  assert.equal(calls.at(-1)[1].image, 'busybox:1.37');
  const again = await app.inject({ method: 'POST', url: '/api/runners/hello/image-update', headers: as(AGENT_TOKEN) });
  assert.equal(again.statusCode, 202);
  assert.equal(calls.at(-1)[1].image, undefined);
});

test('a read token is refused a run\'s output and an image update, with SCOPE_INSUFFICIENT; an agent token gets them', async () => {
  const before = calls.length;
  const output = await app.inject({ method: 'GET', url: '/api/runners/hello/runs/brave-otter/output/output', headers: as(READ_TOKEN) });
  assert.equal(output.statusCode, 403);
  assert.equal(output.json().error, 'SCOPE_INSUFFICIENT');
  const update = await app.inject({ method: 'POST', url: '/api/runners/hello/image-update', headers: as(READ_TOKEN), payload: {} });
  assert.equal(update.statusCode, 403);
  assert.equal(update.json().error, 'SCOPE_INSUFFICIENT');
  assert.equal(calls.length, before, 'nothing ran for the read token');
  const agentOutput = await app.inject({ method: 'GET', url: '/api/runners/hello/runs/brave-otter/output/output', headers: as(AGENT_TOKEN) });
  assert.equal(agentOutput.statusCode, 200);
  assert.equal(agentOutput.body, 'ARCHIVE');
  assert.equal(agentOutput.headers['content-type'], 'application/gzip');
  assert.equal(agentOutput.headers['content-disposition'], "attachment; filename*=UTF-8''hello-brave-otter-output.tar.gz");
  assert.deepEqual(fetched, [['hello', 'brave-otter', 'output']]);
});

test('a file of a kept folder is a download by its whole path, with its length and its own name, and records no fetch', async () => {
  const url = '/api/runners/hello/runs/brave-otter/output/output/sessions/a%20%C3%A9.json';
  assert.equal((await app.inject({ method: 'GET', url, headers: as(READ_TOKEN) })).json().error, 'SCOPE_INSUFFICIENT');
  const before = fetched.length;
  const res = await app.inject({ method: 'GET', url, headers: as(AGENT_TOKEN) });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body, 'hello|brave-otter|output|sessions/a é.json');
  assert.equal(res.headers['content-type'], 'application/octet-stream');
  assert.equal(res.headers['content-length'], String(Buffer.byteLength(res.body)));
  assert.equal(res.headers['content-disposition'], "attachment; filename*=UTF-8''a%20%C3%A9.json");
  assert.equal(fetched.length, before);
});

test('a folder whose archive fails, before its first byte or part way, is not recorded as fetched', async (t) => {
  const whole = folderStream;
  t.after(() => { folderStream = whole; });
  const before = fetched.length;
  const url = '/api/runners/hello/runs/brave-otter/output/output';
  folderStream = () => new Readable({ read() { this.destroy(new Error('the folder cannot be read')); } });
  const res = await app.inject({ method: 'GET', url, headers: as(AGENT_TOKEN) });
  assert.equal(res.statusCode, 500);
  assert.equal(res.json().error, 'INTERNAL_ERROR');
  folderStream = () => Readable.from((async function* fails() {
    yield 'ARCH';
    throw new Error('the folder cannot be read');
  })());
  await app.inject({ method: 'GET', url, headers: as(AGENT_TOKEN) }).catch(() => { /* cut off: no whole answer */ });
  assert.equal(fetched.length, before);
});

test('a HEAD of a folder is no route, and records no fetch; nor is there one for the whole output', async () => {
  const before = fetched.length;
  const head = await app.inject({ method: 'HEAD', url: '/api/runners/hello/runs/brave-otter/output/output', headers: as(AGENT_TOKEN) });
  assert.equal(head.statusCode, 404);
  assert.equal(fetched.length, before);
  const whole = await app.inject({ method: 'GET', url: '/api/runners/hello/runs/brave-otter/output', headers: as(AGENT_TOKEN) });
  assert.equal(whole.statusCode, 404);
  assert.equal(whole.json().error, 'ROUTE_NOT_FOUND');
});

const stat = (state, figures = null) => ({
  state, cpuPercent: figures, memoryUsageMiB: figures, memoryLimitMiB: 256, uptime: figures,
});
const events = (body) => body.split('\n\n').filter((e) => e.startsWith('data: ')).map((e) => JSON.parse(e.slice(6)));

test('a run\'s stats stream sends its figures each interval, and ends after one event with the state ended', async () => {
  samples = [stat('running', 5), stat('ended')];
  sampled = 0;
  const res = await app.inject({ method: 'GET', url: '/api/runners/hello/runs/brave-otter/stats?intervalMs=2000', headers: as(READ_TOKEN) });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(events(res.body), [stat('running', 5), stat('ended')]);
  assert.equal(sampled, 2);
});

test('a stats stream opened on an ended run sends one event and ends; one whose run goes, or whose record breaks, ends with its error', async () => {
  samples = [stat('ended')];
  sampled = 0;
  const ended = await app.inject({ method: 'GET', url: '/api/runners/hello/runs/brave-otter/stats', headers: as(READ_TOKEN) });
  assert.deepEqual(events(ended.body), [stat('ended')]);
  for (const error of [
    createAppError('RUNNER_RUN_NOT_FOUND', 'Runner "hello" holds no run "brave-otter"'),
    asRecordUnreadable(createAppError('PARSE_ERROR', 'The record of run "brave-otter" of "hello" is not valid JSON')),
  ]) {
    samples = [error];
    sampled = 0;
    const gone = await app.inject({ method: 'GET', url: '/api/runners/hello/runs/brave-otter/stats', headers: as(READ_TOKEN) });
    assert.equal(events(gone.body)[0].error, error.code);
    assert.equal(sampled, 1);
  }
});

test('a stats interval outside 2000–60000 ms is refused before the stream opens', async () => {
  for (const intervalMs of [1999, 60001]) {
    const res = await app.inject({ method: 'GET', url: `/api/runners/hello/runs/brave-otter/stats?intervalMs=${intervalMs}`, headers: as(READ_TOKEN) });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'VALIDATION_FAILED');
  }
});
