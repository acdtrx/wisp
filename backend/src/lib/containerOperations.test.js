/*
 * The container commands with the manager, the app modules and the
 * follow-ups' stores mocked (node --test --experimental-test-module-mocks):
 * the lock, the job starter and the follow-up orchestration are the real
 * ones. Every mocked call is recorded in `calls`, in order; a test sets what
 * a mocked function does in `impl`.
 */
import { after, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createAppError } from './appErrors.js';
import { JOB_KIND } from '../../../shared/wireNames.js';

const calls = [];
const impl = {};

/** Named exports that record each call and answer what `impl` says (undefined by default). */
function recorded(names) {
  return Object.fromEntries(names.map((name) => [name, (...args) => {
    calls.push([name, ...args]);
    return impl[name]?.(...args);
  }]));
}

const mockModule = (path, names) => mock.module(new URL(path, import.meta.url).href, { exports: recorded(names) });

mockModule('./containerManager/index.js', [
  'getContainerDir', 'assertContainerState', 'assertContainerNameAvailable', 'listContainers', 'getContainerConfig',
  'createContainer', 'startContainer', 'stopContainer', 'restartContainer', 'killContainer', 'deleteContainer',
  'renameContainer', 'updateContainerConfig', 'validateEnvPatch', 'validateContainerMounts', 'addContainerMount', 'updateContainerMount', 'removeContainerMount',
  'addContainerService', 'updateContainerService', 'removeContainerService', 'planMountFileUpload',
  'commitMountFileUpload', 'assertMountTakesZip', 'planMountZipExtract', 'extractMountZip', 'assertMountOperation',
  'initMountContent', 'deleteMountData', 'deleteRemovedMountData', 'putMountFileTextContent', 'createContainerBackup',
  'readContainerBackup', 'planContainerBackupRestore', 'restoreContainerBackup', 'restoreContainerBackupInPlace', 'resolveContainerBackupDir', 'pullImage',
  'getImageDigest', 'resolveContainerImageRef', 'isLocalImageRef', 'listContainerBackups', 'listReadableContainers',
]);
mockModule('./containerApps/index.js', [
  'createAppContainer', 'applyAppConfig', 'eject', 'maskContainerConfigSecrets', 'getAppModule', 'assertEnvNotAppManaged', 'assertMountNotAppManaged',
  'assertMountListNotAppManaged', 'assertDevicesNotAppManaged', 'prepareMountEdit',
]);
mockModule('./hostCertificateStore.js', ['getHeldCertificate']);
mockModule('./backupDestinations.js', ['resolveBackupDestinations', 'backupToEachDestination']);
mockModule('./backupStatus.js', ['recordBackupAttempt', 'moveBackupStatus', 'forgetBackupStatus']);
mockModule('./sections.js', ['renameWorkloadAssignment', 'removeWorkloadAssignment']);
mockModule('./containerMdnsReconciler.js', ['publishContainer', 'unpublishContainer']);

const {
  editContainerConfig, editContainerMountRow, killContainerNow, saveAgentAppConfig,
  saveContainerAppConfig, startContainerDeleteJob, startContainerDeployJob, startContainerImageUpdateJob, startContainerRestoreJob, startContainerStopJob,
  startContainerZipExtractJob,
} = await import('./containerOperations.js');
const { tryAcquireContainerOperationLock } = await import('./containerOperationLock.js');
const { listJobs, readJob, whenJobEnds } = await import('./jobs/index.js');

/** A container directory of its own, for the commands that write into it. */
const containerDir = mkdtempSync(path.join(tmpdir(), 'wisp-container-ops-test-'));
after(() => rmSync(containerDir, { recursive: true, force: true }));

const log = { debug() {}, info() {}, warn() {}, error() {}, child() { return log; } };

/** The recorded calls by function name, in order. */
const names = () => calls.map(([name]) => name);

/** True while a command holds `name`'s lock. */
function isLocked(name) {
  const release = tryAcquireContainerOperationLock(name, 'test');
  release?.();
  return !release;
}

/** Both names' locks are free again. */
function assertUnlocked(...containerNames) {
  for (const name of containerNames) {
    const release = tryAcquireContainerOperationLock(name, 'test');
    assert.ok(release, `the lock on "${name}" is free`);
    release();
  }
}

beforeEach(() => {
  calls.length = 0;
  for (const key of Object.keys(impl)) delete impl[key];
  impl.getContainerConfig = async () => ({ metadata: {} });
  impl.renameContainer = async (_from, to) => ({ name: to });
  impl.updateContainerConfig = async () => ({ removedMounts: [] });
  impl.getContainerDir = () => containerDir;
});

test('a rename sent with other changes renames, then its follow-ups, then the rest under the new name', async () => {
  await editContainerConfig({ name: 'a', changes: { name: 'b', envPatch: { K: { value: 'v' } } }, log });
  assert.deepEqual(calls.slice(2), [
    ['renameContainer', 'a', 'b'],
    ['renameWorkloadAssignment', 'container', 'a', 'b'],
    ['moveBackupStatus', { type: 'container', from: 'a', to: 'b' }],
    ['unpublishContainer', 'a'],
    ['publishContainer', 'b'],
    ['updateContainerConfig', 'b', { envPatch: { K: { value: 'v' } } }],
  ]);
  assertUnlocked('a', 'b');
});

test('a rename whose other changes fail answers their error, the rename and its follow-ups standing', async () => {
  impl.updateContainerConfig = async () => { throw createAppError('CONFIG_ERROR', 'envPatch.K: a new secret needs a value'); };
  await assert.rejects(
    editContainerConfig({ name: 'a', changes: { name: 'b', envPatch: { K: { secret: true } } }, log }),
    (err) => err.code === 'CONFIG_ERROR',
  );
  assert.deepEqual(names().slice(2), [
    'renameContainer', 'renameWorkloadAssignment', 'moveBackupStatus', 'unpublishContainer', 'publishContainer',
    'updateContainerConfig',
  ]);
  assertUnlocked('a', 'b');
});

test('a failed rename changes nothing else', async () => {
  impl.renameContainer = async () => { throw createAppError('CONTAINER_MUST_BE_STOPPED', 'Stop it first'); };
  await assert.rejects(
    editContainerConfig({ name: 'a', changes: { name: 'b', autostart: true }, log }),
    (err) => err.code === 'CONTAINER_MUST_BE_STOPPED',
  );
  assert.deepEqual(names(), ['renameContainer']);
});

test('devices the app derives are refused before anything is written, a rename sent with them included', async () => {
  const config = { metadata: { app: 'jellyfin' } };
  impl.getContainerConfig = async () => config;
  impl.assertDevicesNotAppManaged = () => { throw createAppError('APP_CONFIG_ONLY', 'Devices of this container are managed by the jellyfin app'); };
  await assert.rejects(editContainerConfig({ name: 'j', changes: { name: 'k', devices: [] }, log }), { code: 'APP_CONFIG_ONLY' });
  assert.deepEqual(calls, [['getContainerConfig', 'j'], ['assertDevicesNotAppManaged', config]]);
  assertUnlocked('j', 'k');
});

test('a zip upload holds the lock from its first byte to the end of its extract, as one job', async () => {
  const held = [];
  impl.planMountZipExtract = async (_name, _mount, staged) => {
    held.push(['plan', isLocked('z')]);
    return { staged };
  };
  impl.extractMountZip = async ({ staged }) => {
    held.push(['extract', isLocked('z'), existsSync(staged)]);
  };
  const ack = await startContainerZipExtractJob({
    name: 'z',
    mountName: 'data',
    stage: async (stagingPath) => {
      held.push(['stage', isLocked('z')]);
      writeFileSync(stagingPath, 'PK');
    },
    log,
  });
  assert.equal(ack.kind, JOB_KIND.CONTAINER_ZIP_EXTRACT);
  assert.equal(await whenJobEnds(ack.jobId), 'done');
  assert.deepEqual(held, [['stage', true], ['plan', true], ['extract', true, true]]);
  assert.deepEqual(readdirSync(containerDir), [], 'the staging file goes with the extract');
  assertUnlocked('z');
});

test('a zip upload refused while it stages answers the error, with no job, no staging file and the lock free', async () => {
  const jobsBefore = listJobs().length;
  await assert.rejects(
    startContainerZipExtractJob({
      name: 'z',
      mountName: 'data',
      stage: async (stagingPath) => {
        writeFileSync(stagingPath, 'PK');
        throw createAppError('UPLOAD_TOO_LARGE', 'File too large');
      },
      log,
    }),
    (err) => err.code === 'UPLOAD_TOO_LARGE',
  );
  assert.equal(listJobs().length, jobsBefore);
  assert.deepEqual(readdirSync(containerDir), []);
  assert.equal(names().includes('extractMountZip'), false);
  assertUnlocked('z');
});

test('a deploy whose start fails on an error with no table code answers INTERNAL_ERROR, saying the container exists', async () => {
  impl.startContainer = async () => { throw Object.assign(new Error("EACCES: permission denied, open '/srv/x/runs/1.log'"), { code: 'EACCES' }); };
  const { jobId } = await startContainerDeployJob({ spec: { name: 'd', image: 'nginx:1.27' }, log });
  assert.equal(await whenJobEnds(jobId), 'error');
  assert.deepEqual(readJob(jobId), {
    ...readJob(jobId),
    error: 'INTERNAL_ERROR',
    detail: 'Container "d" was created but failed to start; it exists, stopped: read its logs, fix it, then start it: '
      + "EACCES: permission denied, open '<path>'",
  });
});

test('a deploy whose settings fail keeps their code and says the container exists, stopped', async () => {
  impl.updateContainerConfig = async () => { throw createAppError('CONFIG_ERROR', 'cpuLimit exceeds the host\'s 4 cores'); };
  const { jobId } = await startContainerDeployJob({ spec: { name: 'd', image: 'nginx:1.27', cpuLimit: 8 }, log });
  assert.equal(await whenJobEnds(jobId), 'error');
  const { error, detail } = readJob(jobId);
  assert.equal(error, 'CONFIG_ERROR');
  assert.equal(detail, 'Container "d" was created but its settings could not be applied; it exists, stopped: fix them, '
    + "then start it: cpuLimit exceeds the host's 4 cores");
  assert.equal(names().includes('startContainer'), false);
});

test('a deploy creates with the env, applies the settings and the command as one update, starts, and answers the container', async () => {
  impl.getContainerConfig = async () => ({ name: 'd', state: 'running' });
  impl.maskContainerConfigSecrets = async (cfg) => ({ ...cfg, masked: true });
  const spec = {
    name: 'd', image: ' nginx:1.27 ', env: { A: '1' }, secretEnv: { S: 'hush' }, command: ['nginx', '-g', 'daemon off;'],
    restartPolicy: 'always', autostart: true, cpuLimit: 0.5, memoryLimitMiB: 128,
  };
  const { jobId } = await startContainerDeployJob({ spec, log });
  assert.equal(await whenJobEnds(jobId), 'done');
  assert.deepEqual(readJob(jobId).result, { name: 'd', state: 'running', masked: true });
  const manager = calls.filter(([name]) => ['createContainer', 'updateContainerConfig', 'startContainer'].includes(name));
  assert.deepEqual(manager.map(([name, ...args]) => [name, ...args.filter((a) => typeof a !== 'function')]), [
    ['createContainer', { name: 'd', image: 'nginx:1.27' }],
    ['updateContainerConfig', 'd', {
      command: ['nginx', '-g', 'daemon off;'], restartPolicy: 'always', autostart: true, cpuLimit: 0.5, memoryLimitMiB: 128,
      envPatch: { A: { value: '1' }, S: { value: 'hush', secret: true } },
    }],
    ['startContainer', 'd'],
  ]);
  assertUnlocked('d');
});

test('a deploy adds its mounts after the settings and before the start, each as the mount route does', async () => {
  const mounts = [
    { type: 'directory', name: 'site', containerPath: '/srv' },
    { type: 'file', name: 'conf', containerPath: '/etc/app.conf', readonly: true, secret: true },
  ];
  const { jobId } = await startContainerDeployJob({ spec: { name: 'd', image: 'nginx:1.27', autostart: true, mounts }, log });
  assert.equal(await whenJobEnds(jobId), 'done');
  assert.deepEqual(calls.find(([name]) => name === 'validateContainerMounts'), ['validateContainerMounts', mounts]);
  const order = names().filter((name) => ['updateContainerConfig', 'addContainerMount', 'startContainer'].includes(name));
  assert.deepEqual(order, ['updateContainerConfig', 'addContainerMount', 'addContainerMount', 'startContainer']);
  assert.deepEqual(calls.filter(([name]) => name === 'addContainerMount').map(([, ...args]) => args), [['d', mounts[0]], ['d', mounts[1]]]);
});

test('a deploy whose mounts are refused answers before any job, and creates nothing', async () => {
  impl.validateContainerMounts = () => { throw createAppError('CONTAINER_MOUNT_DUPLICATE', 'Duplicate mount name "site"'); };
  const jobsBefore = listJobs().length;
  await assert.rejects(
    startContainerDeployJob({ spec: { name: 'd', image: 'nginx:1.27', mounts: [{}, {}] }, log }),
    (err) => err.code === 'CONTAINER_MOUNT_DUPLICATE',
  );
  assert.equal(listJobs().length, jobsBefore);
  assert.equal(names().includes('createContainer'), false);
  assertUnlocked('d');
});

test('a deploy whose mount fails says the container exists, stopped, and starts nothing', async () => {
  impl.addContainerMount = async () => { throw createAppError('INVALID_CONTAINER_MOUNTS', 'Invalid mount name'); };
  const { jobId } = await startContainerDeployJob({ spec: { name: 'd', image: 'x', mounts: [{ type: 'directory', name: 'a', containerPath: '/a' }] }, log });
  assert.equal(await whenJobEnds(jobId), 'error');
  assert.equal(readJob(jobId).error, 'INVALID_CONTAINER_MOUNTS');
  assert.match(readJob(jobId).detail, /^Container "d" was created but mount "a" could not be made; it exists, stopped/);
  assert.equal(names().includes('startContainer'), false);
});

test('a deploy\'s env is checked as a PATCH\'s, before any job: a name given twice is refused, not made secret', async () => {
  impl.validateEnvPatch = (patch) => {
    if (Object.keys(patch).some((key) => !key.trim())) throw createAppError('CONFIG_ERROR', 'An env variable needs a name: an empty one, or one of spaces only, is refused');
  };
  const jobsBefore = listJobs().length;
  for (const [env, secretEnv, detail] of [
    [{ '': 'x' }, {}, 'An env variable needs a name: an empty one, or one of spaces only, is refused'],
    [{ A: '1' }, { A: '2' }, 'Env variable "A" is given twice (in env and secretEnv): give it once'],
    [{ A: '1', ' A ': '2' }, {}, 'Env variable "A" is given twice (in env and env): give it once'],
  ]) {
    await assert.rejects(
      startContainerDeployJob({ spec: { name: 'd', image: 'x', env, secretEnv }, log }),
      (err) => err.code === 'CONFIG_ERROR' && err.message === detail,
    );
  }
  assert.equal(listJobs().length, jobsBefore);
  assert.equal(names().includes('createContainer'), false);
  assertUnlocked('d');
});

test('a deploy with start false leaves the container defined and stopped', async () => {
  const { jobId } = await startContainerDeployJob({ spec: { name: 'd', image: 'nginx:1.27', start: false }, log });
  assert.equal(await whenJobEnds(jobId), 'done');
  assert.equal(names().includes('createContainer'), true);
  assert.equal(names().includes('startContainer'), false);
});

test('a delete is followed by its follow-ups: the .local name, the backup status and the section assignment go', async () => {
  const { jobId } = await startContainerDeleteJob({ name: 'gone', log });
  assert.equal(await whenJobEnds(jobId), 'done');
  assert.deepEqual(calls, [
    ['assertContainerState', 'gone', 'delete'],
    ['deleteContainer', 'gone', true],
    ['unpublishContainer', 'gone'],
    ['forgetBackupStatus', { type: 'container', name: 'gone' }],
    ['removeWorkloadAssignment', 'container', 'gone'],
  ]);
});

test('a delete that could not release the network lease still runs its follow-ups, then fails with that error', async () => {
  impl.deleteContainer = async () => {
    throw createAppError('CONTAINER_DELETE_INCOMPLETE', 'Container "gone" was deleted, but its network lease was not released');
  };
  const { jobId } = await startContainerDeleteJob({ name: 'gone', log });
  assert.equal(await whenJobEnds(jobId), 'error');
  assert.deepEqual(names(), [
    'assertContainerState', 'deleteContainer', 'unpublishContainer', 'forgetBackupStatus', 'removeWorkloadAssignment',
  ]);
});

test('a delete stopped at a failed step runs no follow-ups', async () => {
  impl.deleteContainer = async () => { throw createAppError('CONTAINERD_ERROR', 'Could not delete container "gone": removing its snapshot failed'); };
  const { jobId } = await startContainerDeleteJob({ name: 'gone', log });
  assert.equal(await whenJobEnds(jobId), 'error');
  assert.deepEqual(names(), ['assertContainerState', 'deleteContainer']);
});

test('a kill during a stop cuts its grace period short: it answers at once, and only the stop acts on the task', async () => {
  impl.stopContainer = (_name, { graceSignal }) => new Promise((resolve) => {
    graceSignal.addEventListener('abort', () => {
      calls.push(['grace cut short']);
      resolve({ restartCancelled: false });
    });
  });
  const { jobId } = await startContainerStopJob({ name: 's', log });
  assert.equal(await killContainerNow('s'), undefined);
  assert.equal(await whenJobEnds(jobId), 'done');
  assert.deepEqual(names(), ['assertContainerState', 'stopContainer', 'grace cut short']);
  assert.equal(names().includes('killContainer'), false);
  assertUnlocked('s');
});

test('a kill before the stop has registered its grace period answers CONTAINER_BUSY', async () => {
  const checked = Promise.withResolvers();
  impl.assertContainerState = () => checked.promise;
  impl.stopContainer = async () => ({ restartCancelled: false });
  const stopping = startContainerStopJob({ name: 's', log });
  await assert.rejects(killContainerNow('s'), (err) => err.code === 'CONTAINER_BUSY');
  checked.resolve();
  assert.equal(await whenJobEnds((await stopping).jobId), 'done');
  assert.equal(names().includes('killContainer'), false);
});

test('a kill with no stop running takes the lock and kills', async () => {
  await killContainerNow('k');
  assert.deepEqual(calls, [['assertContainerState', 'k', 'exists'], ['killContainer', 'k']]);
  assertUnlocked('k');
});

test('a broken container is neither killed nor restored over: each answers why its record cannot be read', async () => {
  const unreadable = createAppError('PARSE_ERROR', 'The configuration of container "b" is not valid JSON');
  impl.assertContainerState = async () => { throw unreadable; };
  impl.listContainers = async () => [{ name: 'b', type: 'container', state: 'broken', error: unreadable.message }];
  await assert.rejects(killContainerNow('b'), unreadable);
  await assert.rejects(startContainerRestoreJob({ name: 'b', destinationId: 'local', folderName: 'b', timestamp: 't', log }), unreadable);
  assert.deepEqual(names().filter((n) => n === 'killContainer' || n === 'restoreContainerBackupInPlace'), []);
  assertUnlocked('b');
});

/* ── An agent token's narrowed requests (docs/specs/AUTH.md, The `agent` scope) ── */

const SHARE_MOUNT = { name: 'media', type: 'directory', containerPath: '/media', sourceId: 'nas', subPath: 'films' };
const LOCAL_MOUNT = { name: 'site', type: 'directory', containerPath: '/srv' };

test('an agent token cannot edit a mount backed by a storage mount; the mount is not touched', async () => {
  impl.getContainerConfig = async () => ({ metadata: {}, mounts: [SHARE_MOUNT, LOCAL_MOUNT] });
  calls.length = 0;
  await assert.rejects(
    editContainerMountRow('c', 'media', { readonly: true }, { scope: 'agent' }),
    (err) => err.code === 'SCOPE_INSUFFICIENT' && /Mount "media" is backed by a storage mount/.test(err.message),
  );
  assert.deepEqual(names().filter((n) => n !== 'getContainerConfig' && n !== 'assertMountNotAppManaged'), []);
  assertUnlocked('c');
});

test('the same mount edit passes for a session and an admin token, and a Local mount for an agent token', async () => {
  impl.getContainerConfig = async () => ({ metadata: {}, mounts: [SHARE_MOUNT, LOCAL_MOUNT] });
  for (const [mount, scope] of [['media', null], ['media', 'admin'], ['site', 'agent']]) {
    calls.length = 0;
    await editContainerMountRow('c', mount, { readonly: true }, { scope });
    assert.deepEqual(names().filter((n) => n === 'updateContainerMount'), ['updateContainerMount'], `${mount} ${scope}`);
  }
});

const CADDY = { metadata: { app: 'caddy-reverse-proxy', appConfig: { hosts: [{ subdomain: 'a', target: 'a.local:80' }], other: 'kept' } } };

/** The appConfig handed to the app's save, or the code the save was refused with. */
async function savedAppConfig(save) {
  try {
    await save();
  } catch (err) {
    assert.equal(names().includes('applyAppConfig'), false, 'nothing is saved on a refusal');
    return err.code;
  }
  return calls.find(([n]) => n === 'applyAppConfig')[2];
}

test('an agent token\'s appConfig replaces its agent-writable keys and keeps the rest of the stored config', async () => {
  impl.getContainerConfig = async () => CADDY;
  impl.getAppModule = () => ({ agentWritableAppConfigFields: ['hosts'] });
  const hosts = [{ subdomain: 'b', target: 'b.local:80' }];
  assert.deepEqual(await savedAppConfig(() => saveContainerAppConfig({ name: 'caddy', appConfig: { hosts }, scope: 'agent' })), { hosts, other: 'kept' });
  calls.length = 0;
  assert.deepEqual(await savedAppConfig(() => saveAgentAppConfig('caddy', { hosts })), { hosts, other: 'kept' });
});

test('a session\'s and an admin token\'s appConfig is the whole config', async () => {
  impl.getContainerConfig = async () => CADDY;
  for (const scope of [null, 'admin']) {
    calls.length = 0;
    assert.deepEqual(await savedAppConfig(() => saveContainerAppConfig({ name: 'caddy', appConfig: { domain: 'x' }, scope })), { domain: 'x' });
  }
});

test('a key outside the writable ones, or an app with none, is refused for the scope over REST and for every caller over MCP', async () => {
  impl.getContainerConfig = async () => CADDY;
  for (const writable of [['hosts'], [], undefined]) {
    impl.getAppModule = () => (writable === undefined ? {} : { agentWritableAppConfigFields: writable });
    calls.length = 0;
    assert.equal(await savedAppConfig(() => saveContainerAppConfig({ name: 'caddy', appConfig: { other: 'x' }, scope: 'agent' })), 'SCOPE_INSUFFICIENT');
    calls.length = 0;
    assert.equal(await savedAppConfig(() => saveAgentAppConfig('caddy', { other: 'x' })), 'APP_CONFIG_ONLY');
  }
  assertUnlocked('caddy');
});

test('an agent token\'s appConfig on a generic container is CONFIG_ERROR, as the tool\'s is', async () => {
  impl.getContainerConfig = async () => ({ metadata: {} });
  assert.equal(await savedAppConfig(() => saveContainerAppConfig({ name: 'web', appConfig: { hosts: [] }, scope: 'agent' })), 'CONFIG_ERROR');
  calls.length = 0;
  assert.equal(await savedAppConfig(() => saveAgentAppConfig('web', { hosts: [] })), 'CONFIG_ERROR');
});

test('an image update to a localhost/ ref pulls nothing: a held image is used, and one not held is CONTAINER_IMAGE_NOT_FOUND', async () => {
  impl.isLocalImageRef = (ref) => ref.startsWith('localhost/');
  impl.resolveContainerImageRef = async (ref) => ({ ref, local: ref === 'localhost/myapp:v1' });
  impl.getImageDigest = async (ref) => (ref === 'localhost/myapp:v1' ? 'sha256:01' : null);
  impl.getContainerConfig = async () => ({ image: 'docker.io/library/busybox:latest', state: 'stopped', metadata: {} });

  const held = await startContainerImageUpdateJob({ name: 'web', image: 'localhost/myapp:v1', log });
  assert.equal(await whenJobEnds(held.jobId), 'done');
  assert.equal(readJob(held.jobId).result.image, 'localhost/myapp:v1');
  assert.ok(!names().includes('pullImage'), 'no pull');

  calls.length = 0;
  const missing = await startContainerImageUpdateJob({ name: 'web', image: 'localhost/gone:v1', log });
  assert.equal(await whenJobEnds(missing.jobId), 'error');
  assert.equal(readJob(missing.jobId).error, 'CONTAINER_IMAGE_NOT_FOUND');
  assert.ok(!names().includes('pullImage'), 'no pull');
});

test('an image update to a registry ref, localhost:5000 among them, pulls it', async () => {
  impl.isLocalImageRef = (ref) => ref.startsWith('localhost/');
  impl.resolveContainerImageRef = async (ref) => ({ ref, local: false });
  impl.getContainerConfig = async () => ({ image: 'localhost:5000/app:1', state: 'stopped', metadata: {} });
  const { jobId } = await startContainerImageUpdateJob({ name: 'web', image: 'localhost:5000/app:2', log });
  assert.equal(await whenJobEnds(jobId), 'done');
  assert.deepEqual(calls.filter(([n]) => n === 'pullImage').map(([, ref]) => ref), ['localhost:5000/app:2']);
});
