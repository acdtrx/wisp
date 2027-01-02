/**
 * List containers by merging containerd state with on-disk container.json configs.
 * Maintains an in-memory cache refreshed on containerd events, container.json writes,
 * restart-policy schedule changes, and image-update completion. Owns the containerd events subscription, which
 * also feeds `/tasks/exit` to the restart policy.
 */
import { readdir } from 'node:fs/promises';

import {
  containerError,
  wrapContainerError,
  containerState,
  getClient,
  callStream,
  subscribeContainerdConnect,
  subscribeContainerdDisconnect,
  subscribeContainerdConnectFailed,
  retryConnect,
  NAMESPACE,
} from './containerManagerConnection.js';
import { brokenContainerRow, isContainerRecordUnreadable } from '../containerManagerShared.js';
import { getContainersPath } from './containerPaths.js';
import { getTaskState } from './containerManagerLifecycle.js';
import { containerTaskStatusToUi, taskPid } from './containerTask.js';
import { processUptimeMsFromProc } from './procUptime.js';
import { pendingRestartInForce } from './containerManagerPendingRestart.js';
import { getRegisteredHostname } from '../../mdns/index.js';
import { readLibraryDigestMap } from './containerManagerImageMeta.js';
import { isImageOfContainer, normalizeImageRef } from './containerImageRef.js';
import { readContainerConfig, subscribeContainerConfigWrite } from './containerManagerConfigIo.js';
import { handleTaskExitEvent } from './containerManagerRestartPolicy.js';
import { getScheduledRestart, subscribeScheduledRestartChange } from './containerManagerRestartState.js';
import { createEmitter } from '../../base/index.js';

/**
 * Derived `updateAvailable`: true when the container is running/paused AND
 * its stored `imageDigest` no longer matches the library's current digest
 * for its image ref. Not persisted — computed on every read from two sources
 * of truth (`container.imageDigest` and the image-meta sidecar).
 */
function deriveUpdateAvailable(config, state, libraryDigests) {
  if (state !== 'running' && state !== 'paused') return false;
  if (!config.imageDigest || !config.image) return false;
  const current = libraryDigests.get(config.image) ?? libraryDigests.get(normalizeImageRef(config.image));
  return !!current && current !== config.imageDigest;
}

/* ── Container list cache (event-driven) ────────────────────────────── */

/** The last list read, or null when the next listContainers() reads it again: not
 *  read yet, the last read failed or held a broken container (nothing signals the
 *  repair of its record by hand), or the events stream broke. */
let containerListCache = null;
/** What the subscribers were last told, by value (see announce); null: nothing yet. */
let lastAnnounced = null;
/** The list they were last told, or null: nothing yet, or an error. */
let lastAnnouncedList = null;
let readPromise = null;
let refreshQueued = false;
/** Resolvers waiting for a refresh that starts after they asked. */
let refreshWaiters = [];
let eventsStream = null;
const listChange = createEmitter('[containerManager] list-change', () => containerState.logger);

/** Containerd event topics that change the image store (GET /api/containers/images). */
const IMAGE_TOPICS = new Set(['/images/create', '/images/update', '/images/delete']);

/** Notified after containerd reports an image created, updated or deleted in
 *  Wisp's namespace — every writer, a pull, a delete or `ctr` from outside. No
 *  replay: a cue to list the images again. */
const imagesChange = createEmitter('[containerManager] images-change', () => containerState.logger);

export const subscribeImagesChange = imagesChange.subscribe;

function announceImagesChange() {
  imagesChange.emit();
}

/** Containerd event topics that affect what listContainers returns. */
const LIST_AFFECTING_TOPICS = new Set([
  '/tasks/start',
  '/tasks/exit',
  '/tasks/oom',
  '/tasks/delete',
  '/tasks/paused',
  '/tasks/resumed',
  '/containers/create',
  '/containers/update',
  '/containers/delete',
]);

/**
 * The names of the directories under the containers root; a missing root is none. One
 * that starts with a dot is no container's: a restore keeps its working copies there,
 * and the one it replaced has a `container.json`.
 */
async function readContainerDirNames() {
  const basePath = getContainersPath();
  try {
    const dirs = await readdir(basePath, { withFileTypes: true });
    return dirs.filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw wrapContainerError('INTERNAL_ERROR', `Cannot read the containers directory ${basePath}`, err);
  }
}

/** name → why its record cannot be read, as last logged: the records are read often, so each is logged once while it lasts. */
const loggedBroken = new Map();

/** Every read of all the records tells it the rows it has, the broken ones among them. */
function logBroken(rows) {
  const broken = new Map(rows.filter((c) => c.state === 'broken').map((c) => [c.name, c.error]));
  for (const [name, error] of broken) {
    if (loggedBroken.get(name) === error) continue;
    containerState.logger?.warn?.({ container: name, err: error }, '[containerManager] a container\'s record cannot be read: it is listed as broken and passed over (logged once until that changes)');
  }
  loggedBroken.clear();
  for (const [name, error] of broken) loggedBroken.set(name, error);
}

/**
 * Build the list from the container directories plus each task's state: the
 * whole list, or it throws — NO_CONTAINERD when not connected, INTERNAL_ERROR
 * for an unreadable containers root, a task lookup's own error. One whose record
 * cannot be read is listed as broken. A missing root is no containers; a directory
 * without a `container.json` is not a container (mid-create, or the `files/` a
 * delete kept).
 */
async function fetchContainerListFromDisk() {
  if (!containerState.connected) {
    throw containerError('NO_CONTAINERD', 'Not connected to containerd');
  }
  const names = await readContainerDirNames();

  const results = [];
  const libraryDigests = await readLibraryDigestMap();

  for (const name of names) {
    let config;
    try {
      config = await readContainerConfig(name);
    } catch (err) {
      if (err.code === 'CONTAINER_NOT_FOUND') continue;
      if (!isContainerRecordUnreadable(err)) throw err;
      results.push(brokenContainerRow(name, err));
      continue;
    }

    const task = await getTaskState(name);
    const state = task ? containerTaskStatusToUi(task) : 'stopped';

    results.push({
      name,
      uuid: config.uuid ?? null,
      type: 'container',
      image: config.image || '',
      state,
      iconId: config.iconId ?? null,
      autoBackup: config.autoBackup === true,
      updateAvailable: deriveUpdateAvailable(config, state, libraryDigests),
      scheduledRestart: getScheduledRestart(name),
      pendingRestart: await pendingRestartInForce(config, taskPid(task)),
    });
  }

  logBroken(results);
  return results;
}

/**
 * Tell the subscribers a read's outcome — the list, or null for an error —
 * only when it differs from what they were last told: a list unequal by value,
 * a list after an error or an error after a list, or another error. A read
 * that gives the same answer tells nobody, so a subscriber whose own work
 * fails cannot set off read after read. Each is told the list before it too.
 */
function announce(list, err) {
  const key = err
    ? `error ${err.code}\n${err.message}\n${err.raw ?? ''}`
    : `list ${JSON.stringify(list)}`;
  if (key === lastAnnounced) return;
  lastAnnounced = key;
  const previous = lastAnnouncedList;
  lastAnnouncedList = list;
  listChange.emit(list, previous);
}

/** The list is stale: the next listContainers() reads it. Tells nobody. */
function markContainerListStale() {
  containerListCache = null;
}

/**
 * Read the list: one read at a time, shared by every caller that asks
 * meanwhile (a subscriber that asks while it is told joins the same read). A
 * read that succeeds becomes the cache; one that fails, or that holds a broken
 * container, leaves the list stale.
 */
function readContainerList() {
  if (!readPromise) {
    const waiters = refreshWaiters;
    refreshWaiters = [];
    refreshQueued = false;
    readPromise = fetchContainerListFromDisk()
      .then((list) => {
        containerListCache = list.some((c) => c.state === 'broken') ? null : list;
        announce(list, null);
        return list;
      })
      .catch((err) => { markContainerListStale(); announce(null, err); throw err; })
      .finally(() => {
        readPromise = null;
        for (const resolve of waiters) resolve();
        if (refreshQueued) readContainerList().catch(logRefreshFailure);
      });
  }
  return readPromise;
}

function logRefreshFailure(err) {
  containerState.logger?.warn?.({ err: err.message }, '[containerManager] container list refresh failed');
}

/**
 * Refresh the list cache. A call while a read is in flight queues exactly
 * one follow-up. The returned promise resolves once a read that started
 * after this call has finished (never rejects — failures are logged), so a
 * caller that awaits it reads its own writes through `listContainers()`.
 */
export function refreshContainerListCache() {
  // No cache without the events stream (listContainers reads disk on every call).
  if (!containerState.watchEvents) return Promise.resolve();
  const done = new Promise((resolve) => { refreshWaiters.push(resolve); });
  if (readPromise) {
    refreshQueued = true;
  } else {
    readContainerList().catch(logRefreshFailure);
  }
  return done;
}

// Stream-level errors (e.g. `UNAVAILABLE: Connection dropped`) don't trigger
// the gRPC channel-level disconnect handler, so without an explicit reconnect
// the subscription stays dead until backend restart and the list cache goes
// deaf to every subsequent lifecycle event. The same loop retries a connect
// that failed (containerd down when Wisp started): it is the one reconnect.
const EVENTS_RECONNECT_INITIAL_MS = 1000;
const EVENTS_RECONNECT_MAX_MS = 30000;
let eventsReconnectDelayMs = EVENTS_RECONNECT_INITIAL_MS;
let eventsReconnectTimer = null;

/** Notified each time the events stream is opened again after it broke, which is how a
 *  containerd that restarts shows (isContainerdConnected stays true): events were missed
 *  meanwhile. containerd may still be away, and the stream then breaks again. No replay. */
const containerdReconnect = createEmitter('[containerManager] reconnect', () => containerState.logger);

export const subscribeContainerdReconnect = containerdReconnect.subscribe;

function scheduleEventsReconnect() {
  if (eventsReconnectTimer || !containerState.clients || !containerState.watchEvents) return;
  const delay = eventsReconnectDelayMs;
  eventsReconnectDelayMs = Math.min(eventsReconnectDelayMs * 2, EVENTS_RECONNECT_MAX_MS);
  eventsReconnectTimer = setTimeout(() => {
    eventsReconnectTimer = null;
    if (!containerState.connected) {
      // A connect that succeeds runs the connect subscribers below, which
      // start the stream and read the list.
      retryConnect().catch((err) => {
        containerState.logger?.warn?.({ err: err?.message || String(err) }, 'containerd connect failed — retrying');
        scheduleEventsReconnect();
      });
      return;
    }
    startEventsStream();
    // Catch up on anything that happened during the gap: the list, and the image
    // store (no image event reached us meanwhile).
    refreshContainerListCache();
    announceImagesChange();
    containerdReconnect.emit();
  }, delay);
}

function clearEventsReconnect() {
  if (eventsReconnectTimer) {
    clearTimeout(eventsReconnectTimer);
    eventsReconnectTimer = null;
  }
  eventsReconnectDelayMs = EVENTS_RECONNECT_INITIAL_MS;
}

function startEventsStream() {
  if (eventsStream || !containerState.connected || !containerState.watchEvents) return;
  try {
    eventsStream = callStream(getClient('events'), 'subscribe', { filters: [] });
    eventsStream.on('data', (envelope) => {
      // First event after a (re)subscribe proves the stream is healthy.
      eventsReconnectDelayMs = EVENTS_RECONNECT_INITIAL_MS;
      if (envelope?.topic && LIST_AFFECTING_TOPICS.has(envelope.topic)) {
        refreshContainerListCache();
      }
      if (envelope?.topic === '/tasks/exit') handleTaskExitEvent(envelope.event);
      if (IMAGE_TOPICS.has(envelope?.topic) && (!envelope.namespace || envelope.namespace === NAMESPACE)) {
        announceImagesChange();
      }
    });
    eventsStream.on('error', (err) => {
      containerState.logger?.warn?.({ err: err?.message || String(err) }, 'containerd events stream error — will reconnect');
      stopEventsStream();
      // containerd may be gone: the list is read again by whoever next asks for
      // it (with a tab open, the host stats every 5 s).
      markContainerListStale();
      scheduleEventsReconnect();
    });
    eventsStream.on('end', () => {
      eventsStream = null;
      scheduleEventsReconnect();
    });
  } catch (err) {
    containerState.logger?.warn?.({ err: err?.message || String(err) }, 'containerd events subscribe failed — will reconnect');
    eventsStream = null;
    scheduleEventsReconnect();
  }
}

function stopEventsStream() {
  if (!eventsStream) return;
  try { eventsStream.cancel(); } catch { /* a stream that already ended refuses the cancel: it is ended either way */ }
  eventsStream = null;
}

subscribeContainerdConnect(() => {
  clearEventsReconnect();
  startEventsStream();
  refreshContainerListCache();
  announceImagesChange(); // image events missed while containerd was away
});
subscribeContainerdConnectFailed(scheduleEventsReconnect);
subscribeContainerdDisconnect(() => {
  clearEventsReconnect();
  stopEventsStream();
  markContainerListStale();
  lastAnnounced = null;
  lastAnnouncedList = null;
});
subscribeContainerConfigWrite(refreshContainerListCache);
subscribeScheduledRestartChange(refreshContainerListCache);

/**
 * Subscribe to the container list's changes: `handler(list, previous)` when a
 * read gives a list other than the one last announced, `handler(null, previous)`
 * when it fails where the last announcement was a list or another error.
 * `previous` is the list last announced, null when that was an error or there
 * was none since containerd was connected. Returns an unsubscribe.
 */
export const subscribeContainerListChange = listChange.subscribe;

/**
 * List all containers (summary for the left panel list).
 * Returns only fields rendered by the sidebar; runtime details (pid, uptime,
 * resource limits, etc.) are served by getContainerConfig and the per-container
 * stats SSE — fetching them per-tick here is wasted work.
 */
export async function listContainers() {
  // Without the events stream nothing keeps the cache coherent — read disk each time.
  if (!containerState.watchEvents) return fetchContainerListFromDisk();
  return containerListCache ?? readContainerList();
}

/**
 * Every container whose record can be read, with the record, from the records alone: no
 * containerd needed. One that cannot be read is left out, where `listContainers` has it
 * as broken, and logged as there: once while it lasts.
 * @returns {Promise<Array<{ name: string, config: object }>>}
 */
export async function readReadableContainers() {
  const found = [];
  const broken = [];
  for (const name of await readContainerDirNames()) {
    try {
      found.push({ name, config: await readContainerConfig(name) });
    } catch (err) {
      if (err.code === 'CONTAINER_NOT_FOUND') continue; // no record: not a container
      if (!isContainerRecordUnreadable(err)) throw err;
      broken.push(brokenContainerRow(name, err));
    }
  }
  logBroken(broken);
  return found;
}

/** The name and `uuid` of each of `readReadableContainers`. */
export async function listReadableContainers() {
  return (await readReadableContainers()).map(({ name, config }) => ({ name, uuid: config.uuid ?? null }));
}

/**
 * Number of containers in the running state (for host stats bar).
 */
export async function getRunningContainerCount() {
  const list = await listContainers();
  return list.filter((c) => c.state === 'running').length;
}

/**
 * Containers whose mounts reference a storage-mount entry by id: a host mount
 * delete refuses while any container still has `mounts[*].sourceId ===
 * mountId` (its next start would bind a missing source). Reads the container
 * list and each config; a read that fails, a broken container's with it, throws, so
 * the delete is refused rather than reading the failure as "nobody uses it".
 */
export async function findContainersUsingStorageMount(mountId) {
  const refs = [];
  for (const entry of await listContainers()) {
    const config = await readContainerConfig(entry.name);
    const mounts = Array.isArray(config?.mounts) ? config.mounts : [];
    if (mounts.some((m) => m && m.sourceId === mountId)) refs.push(entry.name);
  }
  return refs;
}

/**
 * Which containers use an image, as one read of them: a function of an image
 * name exactly as containerd lists it, answering the containers' names. Reads the
 * container list and each config; a read that fails, a broken container's with it,
 * throws.
 */
export async function readContainerImageUsers() {
  const refs = [];
  for (const { name } of await listContainers()) {
    refs.push({ name, image: (await readContainerConfig(name)).image });
  }
  return (imageName) => refs.filter((r) => isImageOfContainer(imageName, r.image)).map((r) => r.name);
}

/** The containers that use the image `imageName` (readContainerImageUsers). */
export async function findContainersUsingImage(imageName) {
  return (await readContainerImageUsers())(imageName);
}

/**
 * Get the full config for a single container (for detail view). Writes nothing:
 * the stored config plus runtime state. A record found broken, which nothing signals,
 * makes the list stale, so the next one says it.
 */
export async function getContainerConfig(name) {
  let config;
  try {
    config = await readContainerConfig(name);
  } catch (err) {
    if (isContainerRecordUnreadable(err)) markContainerListStale();
    throw err;
  }

  const task = await getTaskState(name);
  const state = task ? containerTaskStatusToUi(task) : 'stopped';
  const pid = taskPid(task);

  // Null, never zero, for what the container does not have: an uptime unless it
  // runs, a pid without a process.
  let uptime = null;
  if (state === 'running') {
    uptime = pid ? await processUptimeMsFromProc(pid) : null;
    if (uptime == null && containerState.containerStartTimes.has(name)) {
      uptime = Date.now() - containerState.containerStartTimes.get(name);
    }
  }

  if (!(await pendingRestartInForce(config, pid))) delete config.pendingRestart;

  const localDns = config.localDns === true;

  const libraryDigests = await readLibraryDigestMap();

  return {
    ...config,
    localDns,
    mdnsHostname: localDns ? getRegisteredHostname(name) : null,
    state,
    pid,
    uptime,
    type: 'container',
    updateAvailable: deriveUpdateAvailable(config, state, libraryDigests),
    scheduledRestart: getScheduledRestart(name),
  };
}
