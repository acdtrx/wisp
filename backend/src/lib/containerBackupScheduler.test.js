/*
 * The scheduled run with the manager, the app modules, the settings and the
 * stores mocked (node --test --experimental-test-module-mocks): the container
 * backup operation, its lock and the job starter are the real ones. Every
 * mocked call is recorded in `calls`, in order; a test sets what a mocked
 * function does in `impl`. */
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';

import { createAppError } from './appErrors.js';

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
  'getImageDigest', 'resolveContainerImageRef', 'isLocalImageRef', 'listContainerBackups', 'listReadableContainers', 'deleteContainerBackup', 'isContainerRecordUnreadable',
]);
/** The errors a broken container's record gives. */
const unreadables = new WeakSet();
impl.isContainerRecordUnreadable = (err) => unreadables.has(err);
mockModule('./containerApps/index.js', [
  'createAppContainer', 'applyAppConfig', 'eject', 'maskContainerConfigSecrets', 'getAppModule', 'assertEnvNotAppManaged', 'assertMountNotAppManaged',
  'assertMountListNotAppManaged', 'assertDevicesNotAppManaged', 'prepareMountEdit',
]);
mockModule('./settings.js', ['getSettings', 'listConfiguredBackupRoots']);
mockModule('./backupDestinations.js', ['resolveBackupDestinations', 'backupToEachDestination']);
mockModule('./backupStatus.js', ['recordBackupAttempt', 'moveBackupStatus', 'forgetBackupStatus']);
mockModule('./sections.js', ['renameWorkloadAssignment', 'removeWorkloadAssignment']);
mockModule('./containerMdnsReconciler.js', ['publishContainer', 'unpublishContainer']);

const { runScheduledBackups } = await import('./containerBackupScheduler.js');
const { tryAcquireContainerOperationLock } = await import('./containerOperationLock.js');

/** A logger that records each line as `[level, fields, message]`. */
function fakeLog() {
  const lines = [];
  const at = (level) => (fields, message) => lines.push([level, fields, message]);
  const log = { lines, debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error'), child: () => log };
  return log;
}

const LOCAL = { id: 'local', path: '/backups', label: 'Local' };

/** One backup to each destination, as lib/backupDestinations.js runs them. */
async function backupToEach(destinations, { push, backupOne, afterEach }) {
  let last;
  for (const dest of destinations) {
    last = await backupOne(dest, push);
    await afterEach?.(dest);
  }
  return last;
}

test('a container busy with another operation is skipped; the run goes on to the next', async () => {
  impl.getSettings = async () => ({ backupSchedule: { destinationIds: ['local'], retainDays: 7, retainWeeks: 4 } });
  impl.listConfiguredBackupRoots = () => ['/backups'];
  impl.listContainers = async () => [{ name: 'busy' }, { name: 'free' }, { name: 'off' }];
  impl.getContainerConfig = async (name) => ({ autoBackup: name !== 'off' });
  impl.assertContainerState = async () => {};
  impl.resolveBackupDestinations = async () => [LOCAL];
  impl.backupToEachDestination = backupToEach;
  impl.createContainerBackup = async () => ({ timestamp: '2026-11-20T03-00-00' });
  impl.listContainerBackups = async () => [];
  impl.listReadableContainers = async () => [];

  const release = tryAcquireContainerOperationLock('busy', 'restore');
  const log = fakeLog();
  try {
    assert.equal(await runScheduledBackups({ trigger: 'test', log }), true);
  } finally {
    release();
  }

  const backups = calls.filter(([name]) => name === 'createContainerBackup');
  assert.deepEqual(backups.map(([, container, path, opts]) => [container, path, opts.origin]), [['free', '/backups', 'scheduled']]);
  assert.ok(log.lines.some(([level, fields, message]) => level === 'warn' && fields.container === 'busy'
    && fields.code === 'CONTAINER_BUSY' && message === 'Backup scheduler: container busy, broken or gone, skipping container'));
  assert.deepEqual(log.lines.at(-1), ['info', { trigger: 'test', backedUp: 1, failed: 0, skipped: 1 }, 'Backup scheduler: run finished']);
});

const DAY_MS = 24 * 60 * 60 * 1000;
/** The folder name of a backup taken `days` days ago, at `time` UTC. */
const stamp = (days, time = '03-00-00') => `${new Date(Date.now() - days * DAY_MS).toISOString().slice(0, 10)}T${time}`;

test('a run reads each manifest at a destination once, and prunes each container after its own backup there by all that is its', async () => {
  const destinations = ['local', 'nas'].map((id) => ({ id, path: `/${id}`, label: id }));
  const names = ['one', 'two', 'three', 'four'];
  const workloadId = (name) => `id-of-${name}`;
  /** What is on the destinations: each backup's path → its manifest. */
  const stored = new Map();
  const write = (dest, folder, timestamp, manifest) => stored.set(`${dest.path}/containers/${folder}/${timestamp}`, { origin: 'scheduled', ...manifest });
  for (const dest of destinations) {
    for (const name of names) {
      // Today's earlier one gives way to the run's own; of the three days kept, the oldest has two.
      for (const at of [stamp(0, '00-00-00'), stamp(1), stamp(2), stamp(2, '01-00-00'), stamp(3)]) write(dest, name, at, { workloadId: workloadId(name) });
      write(dest, name, stamp(9), { workloadId: workloadId(name), origin: 'manual' });
    }
    write(dest, 'two-before', stamp(4), { workloadId: workloadId('two') }); // from before its rename
    write(dest, 'one', stamp(5), { workloadId: 'of-one-gone' }); // another container's, which had the name
  }

  impl.getSettings = async () => ({ backupSchedule: { destinationIds: ['local', 'nas'], retainDays: 3, retainWeeks: 0 } });
  impl.listContainers = async () => names.map((name) => ({ name }));
  impl.getContainerConfig = async () => ({ autoBackup: true });
  impl.assertContainerState = async () => {};
  impl.resolveBackupDestinations = async () => destinations;
  impl.backupToEachDestination = backupToEach;
  impl.listReadableContainers = async () => names.map((name) => ({ name, uuid: workloadId(name) }));
  // The manager's contract: what is there now, a manifest read unless the caller has it.
  const manifestReads = [];
  impl.listContainerBackups = async ([dest], manifests = new Map()) => [...stored].filter(([path]) => path.startsWith(`${dest.path}/`)).map(([path, onDisk]) => {
    if (!manifests.has(path)) {
      manifestReads.push(path);
      manifests.set(path, onDisk);
    }
    const [name, timestamp] = path.split('/').slice(-2);
    return { name, timestamp, path, ...manifests.get(path) };
  });
  const made = stamp(0, '23-59-59');
  const steps = [];
  impl.createContainerBackup = async (name, path) => {
    write({ path }, name, made, { workloadId: workloadId(name) });
    steps.push(`backup ${name}`);
    return { timestamp: made };
  };
  impl.deleteContainerBackup = async (path) => {
    stored.delete(path);
    steps.push(`prune ${path}`);
  };

  await runScheduledBackups({ trigger: 'test', log: fakeLog() });

  const pruned = (dest, name) => [
    `${name}/${stamp(0, '00-00-00')}`, `${name}/${stamp(2, '01-00-00')}`, `${name}/${stamp(3)}`, ...(name === 'two' ? [`two-before/${stamp(4)}`] : []),
  ].map((backup) => `prune /${dest}/containers/${backup}`);
  assert.deepEqual(steps, names.flatMap((name) => ['local', 'nas'].flatMap((dest) => [`backup ${name}`, ...pruned(dest, name)])));
  // At each destination: six of each container, two more, and the one the run made of each.
  assert.equal(manifestReads.length, 2 * (4 * 6 + 2 + 4));
  assert.equal(new Set(manifestReads).size, manifestReads.length);
});

/** A run over containers `a` and `b` to `destinationIds`, where the mount `usb` cannot be mounted once `unplugged()` is true. */
async function runWithUsb(destinationIds, unplugged) {
  calls.length = 0;
  impl.getSettings = async () => ({ backupSchedule: { destinationIds, retainDays: 7, retainWeeks: 4 } });
  impl.listContainers = async () => [{ name: 'a' }, { name: 'b' }];
  impl.getContainerConfig = async () => ({ autoBackup: true });
  impl.assertContainerState = async () => {};
  impl.resolveBackupDestinations = async (ids, { onUnmountable }) => {
    const found = ids.filter((id) => {
      if (id !== 'usb' || !unplugged()) return true;
      onUnmountable(id, createAppError('BACKUP_MOUNT_FAILED', 'Drive "USB" is not connected'));
      return false;
    });
    if (found.length === 0) throw createAppError('BACKUP_DEST_NONE', 'No backup destination');
    return found.map((id) => ({ id, path: `/${id}`, label: id }));
  };
  impl.backupToEachDestination = backupToEach;
  impl.createContainerBackup = async () => ({ timestamp: stamp(0) });
  impl.listContainerBackups = async () => [];
  impl.listReadableContainers = async () => [];
  const log = fakeLog();
  await runScheduledBackups({ trigger: 'test', log });
  return {
    backups: calls.filter(([name]) => name === 'createContainerBackup').map(([, container, path]) => `${container} ${path}`),
    pruned: calls.filter(([name]) => name === 'listContainerBackups').map(([, [dest]]) => dest.id),
    recorded: calls.filter(([name]) => name === 'recordBackupAttempt').map(([, attempt]) => [attempt.name, attempt.ok, attempt.destinationIds]),
    leftOut: log.lines.filter(([, , message]) => message.includes('left out of the run')).map(([level, fields]) => [level, fields.destination, fields.err]),
    last: log.lines.at(-1),
  };
}
const LEFT_OUT = [['warn', 'usb', 'Drive "USB" is not connected']];

test('a destination that cannot be mounted is left out, said once; every container is backed up to the others, with their retention', async () => {
  const run = await runWithUsb(['usb', 'local'], () => true);
  assert.deepEqual(run.backups, ['a /local', 'b /local']);
  assert.deepEqual(run.pruned, ['local', 'local']);
  assert.deepEqual(run.recorded, [['a', true, ['local']], ['b', true, ['local']]]);
  assert.deepEqual(run.leftOut, LEFT_OUT);
});

test('one that goes away during the run is left out from then on', async () => {
  const run = await runWithUsb(['local', 'usb'], () => calls.some(([name, container]) => name === 'createContainerBackup' && container === 'a'));
  assert.deepEqual(run.backups, ['a /local', 'a /usb', 'b /local']);
  assert.deepEqual(run.leftOut, LEFT_OUT);
});

test('with no other destination the run ends, and nothing is recorded', async () => {
  const run = await runWithUsb(['usb'], () => true);
  assert.deepEqual([run.backups, run.recorded, run.leftOut], [[], [], LEFT_OUT]);
  assert.deepEqual(run.last, ['info', { trigger: 'test', backedUp: 0, failed: 0, skipped: 0 }, 'Backup scheduler: run finished']);
});

test('a broken container is skipped with a line that names it, one that breaks during the run too; the run does the others', async () => {
  calls.length = 0;
  const unreadable = (name) => {
    const err = createAppError('PARSE_ERROR', `The configuration of container "${name}" is not valid JSON`);
    unreadables.add(err);
    throw err;
  };
  impl.getSettings = async () => ({ backupSchedule: { destinationIds: ['local'], retainDays: 7, retainWeeks: 4 } });
  impl.listContainers = async () => ['broken', 'breaks', 'fine'].map((name) => ({ name }));
  impl.getContainerConfig = async (name) => (name === 'broken' ? unreadable(name) : { autoBackup: true });
  impl.assertContainerState = async (name) => { if (name === 'breaks') unreadable(name); };
  impl.resolveBackupDestinations = async () => [LOCAL];
  impl.backupToEachDestination = backupToEach;
  impl.createContainerBackup = async () => ({ timestamp: stamp(0) });
  impl.listContainerBackups = async () => [];
  const log = fakeLog();
  await runScheduledBackups({ trigger: 'test', log });
  assert.deepEqual(calls.filter(([name]) => name === 'createContainerBackup').map(([, name]) => name), ['fine']);
  assert.deepEqual(log.lines.filter(([level]) => level === 'warn').map(([, { container, code }]) => [container, code]), [['broken', 'PARSE_ERROR'], ['breaks', 'PARSE_ERROR']]);
  assert.deepEqual(log.lines.at(-1), ['info', { trigger: 'test', backedUp: 1, failed: 0, skipped: 1 }, 'Backup scheduler: run finished']);
});
