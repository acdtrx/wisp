/**
 * One-off tasks: a task made from an image with a spec of its caller's, run
 * once to its end, then removed — what a runner's run is (lib/runners). All it
 * has in containerd and on the network carries the task's `id`, and nothing of it
 * is in the containers directory, so the container list, the restart policy and
 * the network probe never see it.
 */
import { readdir } from 'node:fs/promises';
import { dirname, posix } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  containerError, containerState, getClient, callUnary, packAny, unpackAny, isWispError,
} from './containerManagerConnection.js';
import { buildOCISpec, OCI_SPEC_TYPE_URL } from './containerManagerSpec.js';
import { getImageConfig } from './containerManagerPull.js';
import { SNAPSHOTTER, SNAPSHOT_REMOVE_DEADLINE_MS, prepareSnapshot } from './containerManagerSnapshot.js';
import {
  setupNetwork, teardownNetwork, resolveContainerResolvConf, primaryIPv4FromCni,
} from './containerManagerNetwork.js';
import { getTaskState } from './containerManagerLifecycle.js';
import { normalizeTaskStatus, timestampToDate } from './containerTask.js';
import { forgetContainerStats, getContainerStats } from './containerManagerStats.js';
import { RUNTIME_NAME } from './containerManagerCreate.js';
import { getContainerNetnsPath, getContainersPath } from './containerPaths.js';

/** The label every one-off task's containerd container carries. */
const ONE_OFF_LABEL = 'wisp.one-off';

const SIGNALS = { SIGTERM: 15, SIGKILL: 9 };

/** How long a removal waits for a killed task to stop before deleting it. */
const KILL_SETTLE_MS = 10_000;

function log() {
  return containerState.logger;
}

/**
 * The task's OCI spec: a container's, its working directory cleaned (`..`,
 * `.` and doubled slashes resolved). runc makes every segment of the path it
 * is given, those before a `..` too, so it gets the path `prepareWorkingDir`
 * does.
 * @param {object} opts - as `startOneOffTask` takes them
 * @param {object} imageConfig
 * @param {string} resolvConfPath
 */
export function oneOffTaskSpec(opts, imageConfig, resolvConfPath) {
  const spec = buildOCISpec({
    name: opts.id,
    command: opts.command,
    env: Object.fromEntries(Object.entries(opts.env).map(([k, value]) => [k, { value }])),
    cpuLimit: opts.cpuLimit,
    memoryLimitMiB: opts.memoryLimitMiB,
    mounts: opts.binds.map((b) => ({ name: b.name, type: 'directory', containerPath: b.containerPath })),
  }, imageConfig, '', {
    resolvConfPath,
    hostname: opts.hostname,
    mountSources: new Map(opts.binds.map((b) => [b.name, b.source])),
  });
  spec.process.cwd = posix.normalize(spec.process.cwd);
  return spec;
}

/**
 * Start a one-off task: the containerd container `id` from `image`, its
 * snapshot, its network on `bridge` with `mac` (a DHCP lease, through CNI),
 * and its task, whose standard output and error the shim appends to
 * `logPath` (the file must exist). Resolves once the process runs.
 *
 * An `id` containerd already has answers CONTAINER_EXISTS, with nothing made
 * or removed: the caller tells its own leftover (`labels`) from another's.
 * An image the library does not hold is CONTAINER_IMAGE_NOT_FOUND. Any other
 * failure removes what this start made, then throws. `signal` aborts the
 * start between its steps, with the same removal.
 *
 * @param {object} opts
 * @param {string} opts.id - the containerd id, netns and CNI name
 * @param {string} opts.image - the image's name in the library
 * @param {string[] | null} opts.command - argv; null runs the image's own
 * @param {Record<string, string>} opts.env - added to the image's env
 * @param {string} opts.hostname
 * @param {number | null} opts.cpuLimit - cores
 * @param {number | null} opts.memoryLimitMiB
 * @param {{ name: string, source: string, containerPath: string }[]} opts.binds - host folders bound read-write
 * @param {(workingDir: string) => Promise<void>} opts.prepareWorkingDir - given the directory the process
 *   starts in, cleaned as the spec has it, before anything is made: runc makes it as root where it is missing, in a bind too. A failure fails the start
 * @param {string} opts.bridge
 * @param {string} opts.mac
 * @param {string} opts.logPath
 * @param {Record<string, string>} opts.labels - the containerd container's labels
 * @param {AbortSignal} [opts.signal]
 * @returns {Promise<{ pid: number, ip: string | null }>}
 */
export async function startOneOffTask(opts) {
  const { id, image, signal } = opts;
  let imageConfig;
  try {
    imageConfig = await getImageConfig(image);
  } catch (err) {
    if (err.code === 'CONTAINER_NOT_FOUND') {
      throw containerError('CONTAINER_IMAGE_NOT_FOUND', `No image ${image} on this host`, err.raw ?? err.message);
    }
    throw err;
  }
  signal?.throwIfAborted();

  const resolvConfPath = await resolveContainerResolvConf(opts.bridge);
  const spec = oneOffTaskSpec(opts, imageConfig, resolvConfPath);
  await opts.prepareWorkingDir(spec.process.cwd);
  signal?.throwIfAborted();

  await callUnary(getClient('containers'), 'create', {
    container: {
      id,
      image,
      runtime: { name: RUNTIME_NAME },
      spec: packAny(OCI_SPEC_TYPE_URL, spec),
      snapshotter: SNAPSHOTTER,
      snapshotKey: id,
      labels: { ...opts.labels, [ONE_OFF_LABEL]: 'true' },
    },
  });

  try {
    signal?.throwIfAborted();
    const rootfs = await prepareSnapshot(id, imageConfig);
    signal?.throwIfAborted();
    const lease = await setupNetwork(id, { interface: opts.bridge, mac: opts.mac });
    signal?.throwIfAborted();
    const logUri = pathToFileURL(opts.logPath).href;
    await callUnary(getClient('tasks'), 'create', { containerId: id, rootfs, stdout: logUri, stderr: logUri });
    signal?.throwIfAborted();
    const { pid } = await callUnary(getClient('tasks'), 'start', { containerId: id });
    return { pid: Number(pid) || 0, ip: primaryIPv4FromCni(lease.ips) };
  } catch (err) {
    // The start's own error is the one to answer; a removal that fails is logged.
    await removeOneOffTask(id).catch((cleanupErr) => {
      log()?.warn?.({ err: cleanupErr?.message || cleanupErr, task: id }, '[containerManager] removing what a failed one-off start made failed');
    });
    throw err;
  }
}

/**
 * Every one-off task's containerd container: `{ id, labels }`, the labels its
 * start gave.
 * @returns {Promise<{ id: string, labels: Record<string, string> }[]>}
 */
export async function listOneOffTasks() {
  const { containers = [] } = await callUnary(getClient('containers'), 'list', { filters: [] });
  return containers
    .filter((c) => c.labels?.[ONE_OFF_LABEL] === 'true')
    .map((c) => ({ id: c.id, labels: c.labels }));
}

/**
 * The network namespaces whose name starts with `prefix` that nothing holds:
 * no containerd container has the name, and no container of Wisp's is named
 * so. What a one-off task's removal could not tear down.
 * @returns {Promise<string[]>}
 */
export async function listStrayOneOffNetns(prefix) {
  let names;
  try {
    names = await readdir(dirname(getContainerNetnsPath('x')));
  } catch (err) {
    if (err.code === 'ENOENT') return []; // no netns at all
    throw err;
  }
  const candidates = names.filter((n) => n.startsWith(prefix));
  if (candidates.length === 0) return [];
  const { containers = [] } = await callUnary(getClient('containers'), 'list', { filters: [] });
  const held = new Set(containers.map((c) => c.id));
  const wispContainers = new Set(await readdir(getContainersPath()).catch(() => [] /* no containers directory: no container holds a name */));
  return candidates.filter((n) => !held.has(n) && !wispContainers.has(n));
}

/**
 * The labels of the containerd container `id`, or null when containerd has
 * none by that id.
 * @returns {Promise<Record<string, string> | null>}
 */
export async function getOneOffTaskLabels(id) {
  try {
    const res = await callUnary(getClient('containers'), 'get', { id });
    return res.container?.labels ?? {};
  } catch (err) {
    if (err.code === 'CONTAINER_NOT_FOUND') return null;
    throw err;
  }
}

/**
 * The task's state: `{ status, pid, exitStatus, exitedAt }`, `status` one of
 * containerd's (RUNNING, STOPPED, …), `exitedAt` a Date once it has exited;
 * null when there is no task (never started, removed, or the host restarted).
 */
export async function getOneOffTask(id) {
  const task = await getTaskState(id);
  if (!task) return null;
  return {
    status: task.status,
    pid: Number(task.pid) || 0,
    exitStatus: task.status === 'STOPPED' ? Number(task.exitStatus ?? 0) : null,
    exitedAt: task.status === 'STOPPED' ? timestampToDate(task.exitedAt) : null,
  };
}

/**
 * Wait for the task to exit: resolves `{ exitStatus, exitedAt }`. No
 * deadline: a task runs as long as it runs. `signal` cancels the wait (it
 * rejects with the signal's reason); a containerd that goes away rejects it
 * (NO_CONTAINERD), and the caller asks again.
 */
export async function waitForOneOffTask(id, { signal } = {}) {
  const res = await callUnary(getClient('tasks'), 'wait', { containerId: id }, { deadlineMs: null, signal });
  return { exitStatus: Number(res.exitStatus ?? 0), exitedAt: timestampToDate(res.exitedAt) };
}

/**
 * Send `signal` ('SIGTERM' | 'SIGKILL') to every process of the task. A task
 * that has gone already is not an error.
 */
export async function signalOneOffTask(id, signal) {
  try {
    await callUnary(getClient('tasks'), 'kill', { containerId: id, signal: SIGNALS[signal], all: true });
  } catch (err) {
    if (err.code === 'CONTAINER_NOT_FOUND') return;
    throw err;
  }
}

/**
 * What the task used, read from its cgroup through containerd once its
 * process has ended and before it is removed: CPU time in seconds, the most
 * memory it held in bytes, and how many of its processes the kernel killed
 * for memory. Null when containerd has no figures for it.
 * @returns {Promise<{ cpuSeconds: number, memoryPeakBytes: number, oomKills: number } | null>}
 */
export async function readOneOffTaskUsage(id) {
  const res = await callUnary(getClient('tasks'), 'metrics', { filters: [`id==${id}`] });
  const data = res.metrics?.length > 0 ? unpackAny(res.metrics[0].data) : null;
  if (!data) return null;
  return {
    cpuSeconds: Number(data.cpu?.usageUsec ?? 0) / 1e6,
    memoryPeakBytes: Number(data.memory?.maxUsage ?? 0),
    oomKills: Number(data.memoryEvents?.oomKill ?? 0),
  };
}

/**
 * A running task's live figures, sampled as a container's are (its CPU from the
 * last sample's): `{ cpuPercent, memoryUsageMiB, uptime }`, each null when the
 * task is not running.
 */
export async function readOneOffTaskStats(id) {
  const { cpuPercent, memoryUsageMiB, uptime } = await getContainerStats(id);
  return { cpuPercent, memoryUsageMiB, uptime };
}

/** Run one removal step; "already gone" is done, any other failure is logged and the removal goes on. */
async function removalStep(id, what, step) {
  try {
    await step();
    return null;
  } catch (err) {
    if (err?.code === 'CONTAINER_NOT_FOUND') return null;
    log()?.warn?.({ err: err?.message || err, task: id }, `[containerManager] one-off task removal: ${what} failed`);
    return err;
  }
}

/** What a removal throws for the step that failed it. */
function removalError(id, err) {
  return isWispError(err) ? err : containerError('CONTAINERD_ERROR', `Removing one-off task ${id} failed`, err?.message);
}

/** Whether the killed task `id` stopped, or went, within the wait. */
async function settleKilledTask(id) {
  const deadline = Date.now() + KILL_SETTLE_MS;
  let sleepMs = 100;
  for (;;) {
    const task = await getTaskState(id);
    if (!task || normalizeTaskStatus(task.status) === 'STOPPED') return true;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    await new Promise((r) => setTimeout(r, Math.min(sleepMs, remaining)));
    sleepMs = Math.min(sleepMs * 2, 2000);
  }
}

/**
 * Remove everything of the one-off task `id`: a task still on is killed
 * first; then the task, the containerd container, its snapshot, its CNI
 * attachment (the DHCP lease is released) and its netns. Idempotent: what is
 * gone already is skipped. A task that could not be ended and deleted keeps all the
 * rest, and that is thrown: containerd would delete the container under a process that
 * is still on, and nothing could find that process again. From there every step is
 * tried; the first failure is thrown once all have run.
 */
export async function removeOneOffTask(id) {
  // The next task on this id is another run's: its first figure is a first one.
  forgetContainerStats(id);
  const task = await getTaskState(id).catch(() => null /* unknown: the task delete below says whether one is there */);
  if (task && normalizeTaskStatus(task.status) !== 'STOPPED') {
    const killError = await removalStep(id, 'kill', () => signalOneOffTask(id, 'SIGKILL'));
    if (!(await settleKilledTask(id))) {
      throw removalError(id, killError ?? containerError('CONTAINERD_ERROR', `One-off task ${id} is still on after it was killed`));
    }
  }
  const taskError = await removalStep(id, 'task delete', () => callUnary(getClient('tasks'), 'delete', { containerId: id }));
  if (taskError) throw removalError(id, taskError);

  const failures = [];
  const keep = (err) => { if (err) failures.push(err); };
  keep(await removalStep(id, 'container delete', () => callUnary(getClient('containers'), 'delete', { id })));
  keep(await removalStep(id, 'snapshot remove', () => callUnary(
    getClient('snapshots'), 'remove', { snapshotter: SNAPSHOTTER, key: id }, { deadlineMs: SNAPSHOT_REMOVE_DEADLINE_MS },
  )));
  keep(await removalStep(id, 'network teardown', () => teardownNetwork(id)));
  if (failures.length > 0) throw removalError(id, failures[0]);
}
