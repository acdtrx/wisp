/*
 * Whose a backup is, through the API: a backup is taken, its workload renamed, and the
 * lists, a restore in place and the scheduled retention still know it. The managers are
 * the Linux ones, on folders of their own, with stand-ins for containerd's clients and
 * for libvirt (node --test --experimental-test-module-mocks).
 */
import { after, before, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import Fastify from 'fastify';

const TOKEN = 'wisp_admin_backups-test-token';

const dir = mkdtempSync(path.join(os.tmpdir(), 'wisp-backups-test-'));
const containersPath = path.join(dir, 'containers');
const vmsPath = path.join(dir, 'vms');
const dest = path.join(dir, 'backups');
writeFileSync(path.join(dir, 'wisp-config.json'), JSON.stringify({
  vmsPath,
  containersPath,
  backupLocalPath: dest,
  backupSchedule: { enabled: false, time: '03:00', destinationIds: ['local'], retainDays: 1, retainWeeks: 0 },
  apiTokens: [{
    id: 'admin', label: 'admin', scope: 'admin', tokenHash: createHash('sha256').update(TOKEN).digest('hex'),
    createdAt: '2026-01-01T00:00:00.000Z',
  }],
}));
// config.js reads the path when it loads: set it before the app is imported.
process.env.WISP_CONFIG_PATH = path.join(dir, 'wisp-config.json');

// Each manager's facade takes its Linux side, on whatever machine the test runs.
mock.method(os, 'platform', () => 'linux');
syncBuiltinESMExports();
// The attempts are written in the repo's config/, which this test leaves alone.
const backupStatus = await import('../lib/backupStatus.js');
mock.module(new URL('../lib/backupStatus.js', import.meta.url).href, {
  exports: { ...backupStatus, recordBackupAttempt: async () => {}, moveBackupStatus: async () => {}, forgetBackupStatus: async () => {} },
});

const { containerState } = await import('../lib/containerManager/linux/containerManagerConnection.js');
const { connectionState } = await import('../lib/vmManager/linux/vmManagerConnection.js');
const { configureManagers } = await import('../lib/managerBootstrap.js');
const { whenJobEnds, readJob } = await import('../lib/jobs/index.js');
const { runScheduledBackups } = await import('../lib/containerBackupScheduler.js');

const warnings = [];
const log = { debug() {}, info() {}, warn: (fields, message) => warnings.push([fields.container, message]), error() {}, child: () => log };

/* containerd: the records by id, no task (every container is stopped), every image held. */
const records = new Map();
const NOT_FOUND = 5;
const answers = (fn) => (request, _metadata, _options, answer) => {
  const value = fn(request);
  if (value) answer(null, value);
  else answer(Object.assign(new Error('not found'), { code: NOT_FOUND }));
};
Object.assign(containerState, {
  connected: true,
  watchEvents: false, // no list cache: each list is read as the test left things
  clients: {
    tasks: { get: answers(() => null) },
    images: { get: answers(() => ({ image: { target: { digest: 'sha256:00' } } })) },
    containers: {
      get: answers(({ id }) => records.has(id) && { container: records.get(id) }),
      create: answers(({ container }) => { records.set(container.id, container); return { container }; }),
      delete: answers(({ id }) => records.delete(id) && {}),
    },
    snapshots: { remove: answers(() => ({})) },
  },
});

/* libvirt: shut off VMs, `{ name, uuid }`, each at a path that its rename does not change. */
const vms = [];
function addVm(name, uuid) {
  const vm = { name, uuid };
  vms.push(vm);
  const xml = () => `<domain type="kvm"><name>${vm.name}</name><uuid>${uuid}</uuid><memory unit="KiB">262144</memory><vcpu>1</vcpu><devices/></domain>`;
  connectionState.domainProxyCache.set(`/vm/${uuid}`, {
    iface: { GetXMLDesc: async () => xml(), GetState: async () => [5, 0], Rename: async (to) => { vm.name = to; } },
    props: { Get: async () => true },
  });
}
const libvirt = {
  ListDomains: async () => vms.map((vm) => `/vm/${vm.uuid}`),
  DomainLookupByName: async (name) => {
    const vm = vms.find((v) => v.name === name);
    if (!vm) throw new Error(`Domain not found: no domain with matching name '${name}'`);
    return `/vm/${vm.uuid}`;
  },
};

connectionState.watchEvents = false;

let app;
const savedEnv = { PATH: process.env.PATH, COPYFILE_DISABLE: process.env.COPYFILE_DISABLE };

before(async () => {
  configureManagers({ logger: log });
  const { buildApp } = await import('../app.js');
  ({ app } = await buildApp(Fastify({ logger: { level: 'silent' } }).log));
  // GNU tar's progress options, which macOS's tar refuses: a stand-in first on PATH drops them.
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'tar'), `#!/bin/sh
for arg; do shift; case $arg in --checkpoint*) ;; *) set -- "$@" "$arg" ;; esac; done
PATH='${savedEnv.PATH}' exec tar "$@"
`, { mode: 0o755 });
  Object.assign(process.env, { PATH: `${bin}:${savedEnv.PATH}`, COPYFILE_DISABLE: '1' });
  mock.timers.enable({ apis: ['Date'] });
});

after(async () => {
  mock.timers.reset();
  await app?.close();
  process.env.PATH = savedEnv.PATH;
  if (savedEnv.COPYFILE_DISABLE === undefined) delete process.env.COPYFILE_DISABLE;
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  for (const folder of [containersPath, vmsPath, dest]) {
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
  }
  records.clear();
  vms.length = 0;
  connectionState.connectIface = libvirt;
  onDay(1);
});

/** Set the clock to 03:00 UTC of that day of November 2026, which names the backups taken then. */
const onDay = (day) => mock.timers.setTime(Date.UTC(2026, 10, day, 3));
const stamp = (day) => `2026-11-${String(day).padStart(2, '0')}T03-00-00`;

const request = (method, where, payload) => app.inject({ method, url: where, payload, headers: { authorization: `Bearer ${TOKEN}` } });

/** Start a job through the API and wait for its end: its ack and its result. */
async function runJob(where, payload) {
  const res = await request('POST', where, payload);
  assert.equal(res.statusCode, 202, res.body);
  const ack = res.json();
  assert.equal(await whenJobEnds(ack.jobId), 'done', JSON.stringify(readJob(ack.jobId)));
  return ack;
}

const dataFile = (name) => path.join(containersPath, name, 'files', 'data');
const configOf = (name) => JSON.parse(readFileSync(path.join(containersPath, name, 'container.json'), 'utf8'));
const dataOf = (name) => readFileSync(dataFile(name), 'utf8');

/** A stopped container whose one file holds `data`. */
function addContainer(name, uuid, data) {
  mkdirSync(path.dirname(dataFile(name)), { recursive: true });
  writeFileSync(dataFile(name), data);
  writeFileSync(path.join(containersPath, name, 'container.json'), JSON.stringify({
    name, uuid, image: 'localhost/app:1', autoBackup: true, mounts: [], network: { type: 'bridge', mac: '02:00:00:00:00:01' },
  }));
  records.set(name, { id: name });
}

async function rename(kind, from, to) {
  const res = await request('PATCH', `/api/${kind}/${from}`, { name: to });
  assert.ok(res.statusCode < 300, res.body);
}

/** The listed backups as `folder/timestamp → workload`. */
async function owners(where = '/api/container-backups') {
  const res = await request('GET', where);
  assert.equal(res.statusCode, 200, res.body);
  return Object.fromEntries(res.json().map((b) => [`${b.vmName ?? b.name}/${b.timestamp}`, b.workload]));
}

/** Change a backup's manifest, as one who can write to the destination may. */
function editManifest(kind, folder, timestamp, change) {
  const file = path.join(dest, kind, folder, timestamp, 'manifest.json');
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  change(manifest);
  writeFileSync(file, JSON.stringify(manifest));
}
const withoutId = (manifest) => { delete manifest.workloadId; };

const restoreOver = (container, name, timestamp, safetyBackup = false) => (
  ['/api/container-backups/restore-in-place', { destinationId: 'local', name, timestamp, container, safetyBackup }]
);

async function assertRefused(container, name, timestamp) {
  const before = [configOf(container), dataOf(container)];
  const res = await request('POST', ...restoreOver(container, name, timestamp, true));
  assert.equal(res.json().error, 'BACKUP_INVALID', res.body);
  assert.deepEqual([configOf(container), dataOf(container)], before);
}

/** `web` backed up on day 1, renamed to `site`, backed up on day 2, and a new `web` made. */
async function renamedAndReplaced() {
  addContainer('web', 'uuid-a', 'first');
  await runJob('/api/containers/web/backup', {});
  await rename('containers', 'web', 'site');
  writeFileSync(dataFile('site'), 'second');
  onDay(2);
  await runJob('/api/containers/site/backup', {});
  addContainer('web', 'uuid-b', 'new');
  onDay(3);
}

test('a renamed container keeps its backups, and a new one under its earlier name has none of them', async () => {
  await renamedAndReplaced();
  assert.deepEqual(await owners(), { [`web/${stamp(1)}`]: 'site', [`site/${stamp(2)}`]: 'site' });
});

test('a backup of a container that is gone belongs to none, a new one of its name included', async () => {
  addContainer('web', 'uuid-a', 'first');
  await runJob('/api/containers/web/backup', {});
  rmSync(path.join(containersPath, 'web'), { recursive: true });
  assert.deepEqual(await owners(), { [`web/${stamp(1)}`]: null });
  addContainer('web', 'uuid-b', 'new');
  assert.deepEqual(await owners(), { [`web/${stamp(1)}`]: null });
});

test('a container backup that records no id belongs to the container of its folder\'s name', async () => {
  await renamedAndReplaced();
  editManifest('containers', 'web', stamp(1), withoutId);
  assert.deepEqual(await owners(), { [`web/${stamp(1)}`]: 'web', [`site/${stamp(2)}`]: 'site' });
});

test('a backup taken under an earlier name is restored in place, after a safety backup of the container', async () => {
  await renamedAndReplaced();
  const ack = await runJob(...restoreOver('site', 'web', stamp(1), true));
  assert.deepEqual(ack.subject, { type: 'container', name: 'site' });
  assert.equal(dataOf('site'), 'first');
  assert.equal(configOf('site').name, 'site');
  assert.equal(configOf('site').uuid, 'uuid-a');
  assert.equal(dataOf('web'), 'new');
  assert.deepEqual(readdirSync(path.join(dest, 'containers', 'site')).sort(), [stamp(2), stamp(3)]);
});

test('a restore in place over a container the backup is not of is refused, and nothing is touched', async () => {
  await renamedAndReplaced();
  await assertRefused('web', 'web', stamp(1));
  await assertRefused('web', 'site', stamp(2));
  // A manifest edited after the operator chose the container does not turn the restore to another.
  editManifest('containers', 'web', stamp(1), (manifest) => { manifest.workloadId = 'uuid-b'; });
  await assertRefused('site', 'web', stamp(1));
  assert.deepEqual(readdirSync(path.join(dest, 'containers', 'site')), [stamp(2)]);
});

test('a restore in place of a backup with no id takes the container its folder and its manifest both name', async () => {
  await renamedAndReplaced();
  editManifest('containers', 'web', stamp(1), withoutId);
  await assertRefused('site', 'web', stamp(1));
  await runJob(...restoreOver('web', 'web', stamp(1)));
  assert.equal(dataOf('web'), 'first');
  assert.equal(configOf('web').uuid, 'uuid-b');

  editManifest('containers', 'site', stamp(2), (manifest) => { withoutId(manifest); manifest.name = 'web'; });
  await assertRefused('site', 'site', stamp(2));
});

test('a restore in place whose archive does not hold the container its manifest names fails, and nothing is touched', async () => {
  await renamedAndReplaced();
  editManifest('containers', 'web', stamp(1), (manifest) => { manifest.name = 'other'; });
  const res = await request('POST', ...restoreOver('site', 'web', stamp(1)));
  assert.equal(res.statusCode, 202, res.body);
  assert.equal(await whenJobEnds(res.json().jobId), 'error');
  assert.equal(dataOf('site'), 'second');
  assert.deepEqual(readdirSync(containersPath).sort(), ['site', 'web']);
});

test('the scheduled retention prunes a container\'s backups under every name it had, and no other\'s', async () => {
  const scheduledRun = async (day) => {
    onDay(day);
    assert.equal(await runScheduledBackups({ trigger: 'test', log }), true);
  };
  addContainer('web', 'uuid-a', 'first');
  await scheduledRun(1);
  await rename('containers', 'web', 'site');
  // One that records no id is the folder's: nobody's once the container is renamed.
  const noId = path.join(dest, 'containers', 'web', '2026-10-01T03-00-00');
  mkdirSync(noId);
  writeFileSync(path.join(noId, 'manifest.json'), JSON.stringify({ type: 'container', name: 'web', origin: 'scheduled' }));

  await scheduledRun(2);
  assert.deepEqual(await owners(), { 'web/2026-10-01T03-00-00': null, [`site/${stamp(2)}`]: 'site' });

  // A new container under the earlier name: it has the one without an id, and prunes it.
  addContainer('web', 'uuid-b', 'new');
  await scheduledRun(3);
  assert.deepEqual(await owners(), { [`web/${stamp(3)}`]: 'web', [`site/${stamp(3)}`]: 'site' });
});

test('a renamed VM keeps its backups, a new one under its earlier name has none, and one with no id goes by its folder', async () => {
  addVm('win', 'uuid-a');
  await runJob('/api/vms/win/backup', {});
  await rename('vms', 'win', 'desk');
  onDay(2);
  await runJob('/api/vms/desk/backup', {});
  assert.deepEqual(await owners('/api/backups'), { [`win/${stamp(1)}`]: 'desk', [`desk/${stamp(2)}`]: 'desk' });

  addVm('win', 'uuid-b');
  assert.deepEqual(await owners('/api/backups'), { [`win/${stamp(1)}`]: 'desk', [`desk/${stamp(2)}`]: 'desk' });
  editManifest('vms', 'win', stamp(1), withoutId);
  assert.deepEqual(await owners('/api/backups'), { [`win/${stamp(1)}`]: 'win', [`desk/${stamp(2)}`]: 'desk' });
  vms.shift();
  assert.deepEqual(await owners('/api/backups'), { [`win/${stamp(1)}`]: 'win', [`desk/${stamp(2)}`]: null });
});

test('without libvirt the VM backups\' list is its error: whose they are is not known', async () => {
  addVm('win', 'uuid-a');
  await runJob('/api/vms/win/backup', {});
  connectionState.connectIface = null;
  const res = await request('GET', '/api/backups');
  assert.equal(res.json().error, 'NO_CONNECTION', res.body);
  assert.equal(existsSync(path.join(dest, 'vms', 'win', stamp(1), 'manifest.json')), true);
});

test('a container whose record cannot be read owns no backup, with a log line, and the others keep theirs', async () => {
  await renamedAndReplaced();
  await runJob('/api/containers/web/backup', {});
  const record = path.join(containersPath, 'site', 'container.json');
  const saved = readFileSync(record);
  writeFileSync(record, '{"name":');
  warnings.length = 0;
  assert.deepEqual(await owners(), { [`web/${stamp(1)}`]: null, [`site/${stamp(2)}`]: null, [`web/${stamp(3)}`]: 'web' });
  assert.deepEqual(warnings, [['site', 'A container\'s record could not be read: it is left out']]);
  editManifest('containers', 'site', stamp(2), withoutId);
  assert.equal((await owners())[`site/${stamp(2)}`], null);
  writeFileSync(record, saved);
  assert.deepEqual(await owners(), { [`web/${stamp(1)}`]: 'site', [`site/${stamp(2)}`]: 'site', [`web/${stamp(3)}`]: 'web' });
});

test('with containerd away the container backups are still listed as their containers\'', async () => {
  addContainer('web', 'uuid-a', 'first');
  await runJob('/api/containers/web/backup', {});
  containerState.connected = false;
  try {
    assert.deepEqual(await owners(), { [`web/${stamp(1)}`]: 'web' });
  } finally {
    containerState.connected = true;
  }
});

test('an id that is no text counts as none', async () => {
  addContainer('web', 'uuid-a', 'first');
  await runJob('/api/containers/web/backup', {});
  for (const id of ['', 7, { uuid: 'uuid-a' }, null]) {
    editManifest('containers', 'web', stamp(1), (manifest) => { manifest.workloadId = id; });
    assert.deepEqual(await owners(), { [`web/${stamp(1)}`]: 'web' });
  }
});

test('a list asked for one name only is refused, never answered with every backup', async () => {
  for (const where of ['/api/backups?vmName=win', '/api/container-backups?containerName=web']) {
    const res = await request('GET', where);
    assert.equal(res.statusCode, 400, res.body);
  }
});
