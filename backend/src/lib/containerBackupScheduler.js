/**
 * The daily container backups (docs/specs/BACKUPS.md, Scheduled backups), app
 * glue. A minute tick fires when the configured time was crossed since the
 * last one; `lastTickAt` is in memory only, so a time that passes while Wisp
 * is down waits for the next day.
 *
 * Containers are backed up one at a time, so at most one is paused, each
 * through the container backup operation (lib/containerOperations.js) with the
 * `scheduled` origin. The tick is one trigger of `runScheduledBackups`
 * (docs/ARCHITECTURE.md, Events); at most one run is on, whatever started it.
 */
import { getSettings, listConfiguredBackupRoots } from './settings.js';
import { listOwnedContainerBackups } from './backupOwners.js';
import { computeScheduledBackupPruneList } from './backupRetention.js';
import {
  listContainers,
  getContainerConfig,
  deleteContainerBackup,
  isContainerRecordUnreadable,
} from './containerManager/index.js';
import { whenJobEnds } from './jobs/index.js';
import { startContainerBackupJob } from './containerOperations.js';

const TICK_MS = 60 * 1000;

let intervalId = null;
let lastTickAt = null;
let runInFlight = false;

/** Most recent Date before-or-at `now` with the schedule's HH:MM (host-local). */
function latestTargetAt(now, time) {
  const [hh, mm] = time.split(':').map((s) => parseInt(s, 10));
  const target = new Date(now);
  target.setHours(hh, mm, 0, 0);
  if (target > now) target.setDate(target.getDate() - 1);
  return target;
}

async function tick(log) {
  const now = new Date();
  /* Clock moved backwards (NTP step, DST weirdness) — re-baseline instead of
   * firing on a boundary we may already have served. */
  if (lastTickAt && now < lastTickAt) {
    lastTickAt = now;
    return;
  }
  const prev = lastTickAt;
  lastTickAt = now;

  let schedule;
  try {
    schedule = (await getSettings()).backupSchedule;
  } catch (err) {
    log.warn({ err }, 'Backup scheduler: failed to read settings');
    return;
  }
  if (!schedule?.enabled) return;

  const target = latestTargetAt(now, schedule.time);
  /* Fire iff the target lies in (prev, now] — at most once per boundary. */
  if (!prev || target <= prev || target > now) return;

  try {
    await runScheduledBackups({ trigger: 'schedule', log });
  } catch (err) {
    log.error({ err }, 'Backup scheduler: run failed');
  }
}

/**
 * Back up every container with Auto Backup on to the schedule's destinations,
 * then prune scheduled-origin backups per its retention — the scheduled run,
 * on demand. Uses `settings.backupSchedule` (destinations, retention) whether
 * or not the schedule is enabled. Returns false when skipped because a run is
 * already in flight.
 * @param {{ trigger?: string, log: import('fastify').FastifyBaseLogger }} opts - `trigger`: what invoked the run, for the log
 * @returns {Promise<boolean>}
 */
export async function runScheduledBackups({ trigger = 'manual', log }) {
  if (runInFlight) {
    log.warn({ trigger }, 'Backup scheduler: previous run still in flight, skipping');
    return false;
  }
  runInFlight = true;
  try {
    await backupAutoBackupContainers(trigger, log);
    return true;
  } finally {
    runInFlight = false;
  }
}

async function backupAutoBackupContainers(trigger, log) {
  const settings = await getSettings();
  const schedule = settings.backupSchedule || {};

  let list;
  try {
    list = await listContainers();
  } catch (err) {
    log.warn({ trigger, err }, 'Backup scheduler: listContainers failed, skipping run');
    return;
  }

  const names = [];
  for (const c of list) {
    try {
      const config = await getContainerConfig(c.name);
      if (config?.autoBackup === true) names.push(c.name);
    } catch (err) {
      // Deleted since the list was read: nothing to back up.
      if (err?.code !== 'CONTAINER_NOT_FOUND') log.warn({ trigger, container: c.name, code: err?.code, err: err?.message, detail: err?.raw }, 'Backup scheduler: container could not be read, skipping container');
    }
  }
  if (names.length === 0) {
    log.info({ trigger }, 'Backup scheduler: fired, no containers with Auto Backup enabled');
    return;
  }
  log.info({ trigger, containers: names, destinations: schedule.destinationIds }, 'Backup scheduler: run started');

  const allowedRoots = listConfiguredBackupRoots(settings);
  let backedUp = 0;
  let failed = 0;
  let skipped = 0;
  /** The manifests the run has read: each retention lists its destination again, and reads only the new ones. */
  const manifests = new Map();
  /** The run's destinations: one that cannot be mounted is out for the rest of it. */
  let { destinationIds } = schedule;
  const onUnmountable = (id, err) => {
    destinationIds = destinationIds.filter((other) => other !== id);
    log.warn({ trigger, destination: id, err: err.message, detail: err.raw }, 'Backup scheduler: destination could not be mounted, left out of the run');
  };

  for (const name of names) {
    let ack;
    try {
      ack = await startContainerBackupJob({
        name,
        origin: 'scheduled',
        destinationIds,
        afterEach: (dest) => pruneScheduledBackups(name, dest, { allowedRoots, manifests, log }),
        onUnmountable,
        log,
      });
    } catch (err) {
      if (err?.code === 'CONTAINER_BUSY' || err?.code === 'CONTAINER_NOT_FOUND' || isContainerRecordUnreadable(err)) {
        log.warn({ container: name, code: err.code, err: err.message, detail: err.raw }, 'Backup scheduler: container busy, broken or gone, skipping container');
        skipped += 1;
        continue;
      }
      /* No destination is left, or one is not configured: it refuses every
       * container alike, so the run ends, and the next boundary is tomorrow. */
      log.warn({ trigger, container: name, code: err?.code, err: err?.message, detail: err?.raw }, 'Backup scheduler: backup could not start, ending run');
      break;
    }
    // One container at a time: at most one is paused.
    if (await whenJobEnds(ack.jobId) === 'done') backedUp += 1;
    else failed += 1;
  }
  log.info({ trigger, backedUp, failed, skipped }, 'Backup scheduler: run finished');
}

/** Retention over the backups at `dest` that are the container's, its earlier names' folders included. */
async function pruneScheduledBackups(name, dest, { allowedRoots, manifests, log }) {
  let rows;
  try {
    rows = (await listOwnedContainerBackups([dest], manifests)).filter((row) => row.workload === name);
  } catch (err) {
    log.warn({ err, container: name, destination: dest.id }, 'Backup scheduler: retention listing failed');
    return;
  }
  const schedule = (await getSettings()).backupSchedule;
  const toDelete = computeScheduledBackupPruneList(rows, {
    retainDays: schedule.retainDays,
    retainWeeks: schedule.retainWeeks,
  });
  for (const row of toDelete) {
    try {
      await deleteContainerBackup(row.path, allowedRoots);
      log.info(
        { container: name, destination: dest.id, folder: row.name, timestamp: row.timestamp },
        'Backup scheduler: pruned scheduled backup',
      );
    } catch (err) {
      log.warn({ err, container: name, folder: row.name, timestamp: row.timestamp }, 'Backup scheduler: prune failed');
    }
  }
}

/** Idempotent. Baseline is "now": a boot after today's boundary does not fire. */
export function startContainerBackupScheduler(log) {
  if (intervalId != null) return;
  lastTickAt = new Date();
  intervalId = setInterval(() => {
    tick(log).catch((err) => log.error({ err }, 'Backup scheduler: tick failed'));
  }, TICK_MS);
  intervalId.unref?.();
}

/** Clears the timer; an in-flight run finishes on its own. */
export function stopContainerBackupScheduler() {
  if (intervalId != null) {
    clearInterval(intervalId);
    intervalId = null;
  }
}
