/**
 * A run from its start to its end (docs/specs/RUNNERS.md, A run). Its task is a
 * containerManager one-off task; everything Wisp keeps of it is in its record.
 *
 * Every run that is on has a handle here, which holds its pool address and
 * follows its end by a wait on its task (retried with a backoff when containerd
 * goes away); only one whose record cannot be read has none (stopFollowing). A restart of Wisp drops the handles and leaves the runs on; its
 * start makes them again before the port opens (runnerBoot.js), so a run
 * started since is never taken for one a restart left.
 *
 * Once a run's task is seen ended, its handle is `ending`: no stop, kill or
 * signal is taken for it, and its task is removed and its address given back
 * only once the signals already sent have been answered, so none reaches the
 * next run on that address. A container whose task runs is never removed,
 * whatever the handles say.
 */
import { mkdir, open, stat } from 'node:fs/promises';

import { isRecordUnreadable } from '../base/index.js';
import { createAppError, errorBody } from '../appErrors.js';
import { log } from '../log.js';
import {
  assertContainerdConnected, getImageDigest, startOneOffTask, getOneOffTaskLabels, getOneOffTask, waitForOneOffTask,
  signalOneOffTask, readOneOffTaskUsage, removeOneOffTask, listOneOffTasks, listStrayOneOffNetns,
} from '../containerManager/index.js';
import {
  getDefaultBridge, ipv4CidrFromProcFibTrie, ipv6GlobalCidrFromProcIfInet6,
} from '../networking/index.js';
import { registerAddress, deregisterAddress, sanitizeHostname, stripCidr } from '../mdns/index.js';
import { announceRunner } from './runnerEvents.js';
import { pickRunName } from './runnerNames.js';
import { firstFreeMac, readMachineId, taskIdForMac } from './macPool.js';
import { runEnv } from './runnerRecord.js';
import { makeWorkingDir } from './runWorkingDir.js';
import {
  listRunNames, makeRunDir, writeRun, updateRun, readRun, runDir, runLogPath, runFolderPath, removeTree, openForReading,
} from './runnerStore.js';

/** The labels of a run's containerd container: its runner and its run. */
const RUNNER_LABEL = 'wisp.runner';
const RUN_LABEL = 'wisp.run';

/** The prefix of a run's task id, netns and CNI name (macPool.js). */
const TASK_ID_PREFIX = 'run-';

/** The backoff of a run's end wait when containerd does not answer. */
const WAIT_RETRY_MIN_MS = 1000;
const WAIT_RETRY_MAX_MS = 30_000;

/** How often the addresses of the runs that are on are read again (a DHCP renewal, SLAAC). */
const ADDRESS_PROBE_MS = 60_000;

/**
 * @typedef {object} RunHandle
 * @property {string} runner
 * @property {string} run
 * @property {'starting' | 'running'} phase
 * @property {string | null} mac - its pool address, once taken
 * @property {number} pid
 * @property {number} stopGraceSeconds - the grace its record carries from its start
 * @property {number | null} stopAt - when Wisp asked it to stop (ms)
 * @property {number | null} killAt - when Wisp killed it, or its runner's delete did (ms)
 * @property {boolean} stopSent - its stop is carried out, once: the launch and a stop can both come to it
 * @property {AbortController} abort - cuts the launch; once the task is on, another, which cuts the end wait
 * @property {ReturnType<typeof setTimeout> | null} graceTimer
 * @property {boolean} ending - its task is seen ended: no stop, kill or signal is taken for it
 * @property {Set<Promise<void>>} signals - signals sent and not yet answered
 * @property {boolean} detached - Wisp is shutting down: leave the run on
 * @property {Promise<void>} ended - settles once the run's end is recorded
 * @property {() => void} markEnded
 */

/** "runner/run" → its handle */
const handles = new Map();

/** The task ids Wisp's start is removing what an ended run left at: no run takes their address meanwhile. */
const sweeping = new Set();

let probeTimer = null;

/** Set once Wisp is shutting down (detachRuns): no start, stop or kill is taken after. */
let shuttingDown = false;

const keyOf = (runner, run) => `${runner}/${run}`;
const mdnsKey = (runner, run) => `runner/${runner}/${run}`;

function newHandle(runner, run, fields = {}) {
  let markEnded;
  const ended = new Promise((resolve) => { markEnded = resolve; });
  const handle = {
    runner, run, phase: 'starting', mac: null, pid: 0, stopGraceSeconds: 0, stopAt: null, killAt: null, stopSent: false,
    abort: new AbortController(), graceTimer: null, ending: false, signals: new Set(), detached: false,
    ended, markEnded, ...fields,
  };
  handles.set(keyOf(runner, run), handle);
  return handle;
}

/**
 * The run's process runs: a stop or a kill signals it from now on. One that came
 * while it started aborted the launch, and must not cut the end wait too.
 */
function noteTaskOn(handle, pid) {
  handle.pid = pid;
  handle.phase = 'running';
  handle.abort = new AbortController();
}

/** Carry out a stop or a kill that came before the run's process was known to run. */
async function carryOutAsked(handle) {
  if (handle.killAt !== null) await signalRun(handle, 'SIGKILL');
  else if (handle.stopAt !== null) await sendStop(handle);
}

/** How a run whose process never ran ends, when a stop or a kill was asked for; null when neither was. */
function askedOutcome(handle) {
  if (handle.killAt !== null) return 'killed';
  return handle.stopAt !== null ? 'stopped' : null;
}

/** The MACs the runs that are on hold. */
function heldMacs() {
  const macs = new Set();
  for (const h of handles.values()) if (h.mac) macs.add(h.mac);
  return macs;
}

/** Whether a run that is on holds the address of task `id`. */
function isAddressHeld(id) {
  return [...heldMacs()].some((mac) => taskIdForMac(mac) === id);
}

/** The handles of a runner's runs that are on. */
export function runHandlesOf(runner) {
  return [...handles.values()].filter((h) => h.runner === runner);
}

/**
 * How many runs are on (starting or running) over every runner
 * (docs/specs/HOST-MONITORING.md, Host Stats), from the handles Wisp follows
 * them by: no record is read.
 */
export function countRunsOn() {
  return handles.size;
}

/** Whether the run has a handle: it is on, as Wisp follows it. */
export function isRunOn(runner, run) {
  return handles.has(keyOf(runner, run));
}

/**
 * Refuse a start, a stop or a kill once Wisp is shutting down: the runs are
 * left on, and no longer followed, so none of them would be carried out.
 */
export function assertTakingRunCommands() {
  if (shuttingDown) throw createAppError('SHUTTING_DOWN', 'Wisp is shutting down: send this again once it is back');
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

// ── Start ──────────────────────────────────────────────────────────────

/**
 * The record a run starts with: the runner's settings at the start, what the
 * start gave, and nothing known yet of its image, its address or its end.
 */
function newRunRecord(runner, name, { label, env, input }) {
  return {
    name,
    label: label ?? null,
    state: 'starting',
    outcome: null,
    exitCode: null,
    error: null,
    startedAt: new Date().toISOString(),
    endedAt: null,
    stopRequestedAt: null,
    image: runner.image,
    imageDigest: null,
    command: runner.command ?? null,
    cpuLimit: runner.cpuLimit ?? null,
    memoryLimitMiB: runner.memoryLimitMiB ?? null,
    stopGraceSeconds: runner.stopGraceSeconds,
    folders: (runner.folders ?? []).map((f) => ({ name: f.name, containerPath: f.containerPath, keep: f.keep === true, fetchedAt: null })),
    env: env ?? {},
    input: input?.parts ?? [],
    network: { interface: runner.network?.interface ?? null, mac: null, ip: null, ip6: null },
    mdnsHostname: null,
    usage: null,
  };
}

/**
 * Name a run of `runner` (its record as read under the caller's hold) and
 * write its record, `starting`; then launch it in the background. Answers
 * the run's name once the record is written: what follows is in the record.
 * An `input` fills the run's folders as the launch's first step
 * (`unpack(folderDir)`), and is let go of (`discard()`) once the launch is
 * done with it, however it ends.
 * @param {object} runner - runner.json
 * @param {{ label?: string, env?: Record<string, string>, input?: { parts: { name: string, sizeBytes: number }[], unpack: (folderDir: (folder: string) => string) => Promise<void>, discard: () => Promise<void> } | null }} start
 * @returns {Promise<string>}
 */
export async function createRun(runner, start) {
  assertTakingRunCommands();
  const taken = new Set(await listRunNames(runner.name));
  let name;
  for (;;) {
    name = pickRunName(taken);
    if (await makeRunDir(runner.name, name)) break;
    taken.add(name);
  }
  // The log exists before the shim opens it, and before a log stream reads it.
  await (await open(runLogPath(runner.name, name), 'a', 0o600)).close();
  const record = newRunRecord(runner, name, start);
  await writeRun(runner.name, name, record);
  const handle = newHandle(runner.name, name, { stopGraceSeconds: record.stopGraceSeconds });
  announceRunner(runner.name);
  launch(handle, runner, record, start.input ?? null).catch((err) => {
    log().error({ err: err?.message || err, runner: runner.name, run: name }, '[runners] launch handler threw');
  });
  return name;
}

/** Make each of the run's folders, empty, then fill them from the start's input. */
async function makeFolders(handle, record, input) {
  await mkdir(`${runDir(handle.runner, handle.run)}/folders`, { mode: 0o700 });
  for (const f of record.folders) {
    await mkdir(runFolderPath(handle.runner, handle.run, f.name), { mode: 0o755 });
  }
  if (!input) return;
  await input.unpack((folder) => runFolderPath(handle.runner, handle.run, folder));
  await input.discard();
}

/** Whether the task `id` has a process: it is there, was started and has not ended. */
async function isTaskOn(id) {
  const task = await getOneOffTask(id);
  return task !== null && task.status !== 'STOPPED' && task.status !== 'CREATED';
}

/**
 * Whether the containerd container `id`, with its `labels`, is what an ended
 * run left: a run's, its task not running (gone, stopped, or made and never
 * started), and its run recorded ended or gone with its runner. A container that
 * is not a run's, whose task runs, or whose run is not known to have ended is
 * never removed.
 */
async function isLeftoverOfEndedRun(id, labels) {
  if (!labels?.[RUNNER_LABEL] || !labels[RUN_LABEL]) return false;
  if (await isTaskOn(id)) return false;
  try {
    return (await readRun(labels[RUNNER_LABEL], labels[RUN_LABEL])).state === 'ended';
  } catch (err) {
    // A run gone with its runner left this; one whose record cannot be read is not known to have ended.
    return err?.code === 'RUNNER_RUN_NOT_FOUND' || err?.code === 'RUNNER_NOT_FOUND';
  }
}

/**
 * Start the run's task under the pool's first free address. An id containerd
 * holds for what an ended run left is removed, and the address taken; any
 * other (a run that is on, which Wisp does not follow, or a container not of
 * a run) is passed over for the next address, as is one the start's sweep is at.
 */
async function startUnderPoolMac(handle, opts) {
  const machineId = await readMachineId();
  const passedOver = new Set();
  for (;;) {
    handle.mac = null; // the address it tried last is not taken by it: a leftover removed there is free
    const taken = new Set([...heldMacs(), ...passedOver]);
    const mac = firstFreeMac(machineId, taken);
    const id = taskIdForMac(mac);
    if (sweeping.has(id)) {
      passedOver.add(mac);
      continue;
    }
    handle.mac = mac;
    await updateRun(handle.runner, handle.run, (r) => ({ ...r, network: { ...r.network, mac } }));
    try {
      return await startOneOffTask({ ...opts, id, mac });
    } catch (err) {
      if (err?.code !== 'CONTAINER_EXISTS') throw err;
      const labels = await getOneOffTaskLabels(id);
      if (await isLeftoverOfEndedRun(id, labels)) {
        log().warn({ task: id, runner: labels[RUNNER_LABEL], run: labels[RUN_LABEL] }, '[runners] removing the leftover task of an ended run, to reuse its address');
        try {
          await removeOneOffTask(id);
          continue;
        } catch (removeErr) {
          log().warn({ err: removeErr?.message || removeErr, task: id }, '[runners] removing the leftover task failed: the next address is taken');
          passedOver.add(mac);
          continue;
        }
      }
      log().warn({ task: id, runner: labels?.[RUNNER_LABEL], run: labels?.[RUN_LABEL] }, '[runners] a containerd container that is not an ended run\'s holds this pool address\'s id: the next address is taken');
      passedOver.add(mac);
    }
  }
}

/**
 * Remove the run's own task, made by its launch: only when the containerd
 * container at its address carries its labels, so a container another run or
 * a start's failure left there is never taken for its own.
 */
async function removeOwnTask(handle, what) {
  if (!handle.mac) return;
  const id = taskIdForMac(handle.mac);
  try {
    const labels = await getOneOffTaskLabels(id);
    if (!labels) return;
    if (labels[RUNNER_LABEL] !== handle.runner || labels[RUN_LABEL] !== handle.run) {
      log().warn({ task: id, runner: handle.runner, run: handle.run }, `[runners] ${what}: the container at the run's address is not the run's, and is left`);
      return;
    }
    await removeOneOffTask(id);
  } catch (err) {
    log().warn({ err: err?.message || err, runner: handle.runner, run: handle.run }, `[runners] ${what} failed`);
  }
}

/** The run's addresses as its record and mDNS carry them: bare, without a mask. */
async function readAddresses(pid) {
  const [ip, ip6] = await Promise.all([
    ipv4CidrFromProcFibTrie(pid).catch(() => null /* the process is gone, or not yet readable: no address this time */),
    ipv6GlobalCidrFromProcIfInet6(pid, 'eth0').catch(() => null /* the process is gone, or not yet readable: no address this time */),
  ]);
  return { ip: stripCidr(ip) || null, ip6: stripCidr(ip6) || null };
}

/** Publish `<runner>-<run>.local` for the run's addresses; best-effort, as a container's. Answers the name. */
async function publishRunName(runner, run, ip, ip6) {
  const host = sanitizeHostname(`${runner}-${run}`);
  try {
    await registerAddress(mdnsKey(runner, run), host, ip, ip6);
  } catch (err) {
    log().warn({ err: err?.message || err, runner, run }, '[runners] publishing the run\'s .local name failed');
  }
  return `${host}.local`;
}

async function launch(handle, runner, record, input) {
  try {
    await launchTask(handle, runner, record, input);
  } catch (err) {
    // Wisp stopping cut the launch: the next start of Wisp tells what it left (settleCutStart).
    if (handle.detached) {
      log().info({ runner: handle.runner, run: handle.run }, '[runners] Wisp stopped while a run started: its next start finishes the account');
      return;
    }
    await endUnstarted(handle, err);
    return;
  } finally {
    await input?.discard();
  }
  await followToEnd(handle);
}

async function launchTask(handle, runner, record, input) {
  const { signal } = handle.abort;
  const imageDigest = await getImageDigest(record.image);
  if (!imageDigest) {
    throw createAppError('CONTAINER_IMAGE_NOT_FOUND', `No image ${record.image} on this host: "wisp runners update" pulls it again`);
  }
  const bridge = record.network.interface ?? await getDefaultBridge();
  if (!bridge) throw createAppError('CONFIG_ERROR', 'The runner names no bridge, and the host has no default bridge');
  await updateRun(handle.runner, handle.run, (r) => ({ ...r, imageDigest, network: { ...r.network, interface: bridge } }));
  signal.throwIfAborted();
  await makeFolders(handle, record, input);
  signal.throwIfAborted();
  const folderDir = (folder) => runFolderPath(handle.runner, handle.run, folder);
  const { pid, ip } = await startUnderPoolMac(handle, {
    image: record.image,
    command: record.command,
    env: runEnv(runner.env, record.env),
    hostname: handle.run,
    cpuLimit: record.cpuLimit,
    memoryLimitMiB: record.memoryLimitMiB,
    binds: record.folders.map((f) => ({
      name: f.name, containerPath: f.containerPath, source: folderDir(f.name),
    })),
    prepareWorkingDir: (workingDir) => makeWorkingDir(record.folders, workingDir, folderDir),
    bridge,
    logPath: runLogPath(handle.runner, handle.run),
    labels: { [RUNNER_LABEL]: handle.runner, [RUN_LABEL]: handle.run },
    signal,
  });
  noteTaskOn(handle, pid);
  const ip4 = stripCidr(ip) || null;
  const { ip6 } = await readAddresses(pid);
  const mdnsHostname = await publishRunName(handle.runner, handle.run, ip4, ip6);
  await updateRun(handle.runner, handle.run, (r) => ({
    ...r, state: 'running', network: { ...r.network, ip: ip4, ip6 }, mdnsHostname,
  }));
  announceRunner(handle.runner);
  ensureAddressProbe();
  await carryOutAsked(handle);
}

/**
 * The end of a run whose launch failed or was cut: what it made removed,
 * its outcome `failed` with the error, or `stopped` / `killed` when a stop or
 * a kill cut it.
 */
async function endUnstarted(handle, err) {
  await beginEnd(handle);
  const outcome = askedOutcome(handle) ?? 'failed';
  if (outcome === 'failed') {
    log().warn({ err: err?.message || err, code: err?.code, runner: handle.runner, run: handle.run }, '[runners] a run failed to start');
  }
  await removeOwnTask(handle, 'removing a failed start\'s task');
  await recordEnd(handle, {
    outcome,
    exitCode: null,
    usage: null,
    error: outcome === 'failed' ? errorBody(err) : null,
  });
}

// ── Following a run to its end ─────────────────────────────────────────

/**
 * Wait for the run's task to end, then end the run. A task that is gone (the
 * host restarted) ends it `interrupted`; containerd not answering is asked
 * again with a backoff. A detached handle (Wisp shutting down) stops waiting
 * and leaves the run on.
 */
async function followToEnd(handle) {
  const id = taskIdForMac(handle.mac);
  const { signal } = handle.abort;
  let retryMs = WAIT_RETRY_MIN_MS;
  for (;;) {
    if (handle.detached) return;
    let task;
    try {
      task = await getOneOffTask(id);
    } catch (err) {
      if (handle.detached) return;
      log().warn({ err: err?.message || err, runner: handle.runner, run: handle.run }, '[runners] reading a run\'s task failed: asking again');
      await sleep(retryMs, signal);
      retryMs = Math.min(retryMs * 2, WAIT_RETRY_MAX_MS);
      continue;
    }
    if (!task) {
      await endRun(handle, { outcome: 'interrupted', exitCode: null, endedAt: null });
      return;
    }
    if (task.status === 'STOPPED') {
      await endRun(handle, { exitCode: task.exitStatus, endedAt: task.exitedAt });
      return;
    }
    handle.pid = task.pid || handle.pid;
    try {
      await waitForOneOffTask(id, { signal });
      retryMs = WAIT_RETRY_MIN_MS;
    } catch (err) {
      if (handle.detached) return;
      if (!signal.aborted) {
        log().warn({ err: err?.message || err, runner: handle.runner, run: handle.run }, '[runners] waiting for a run\'s end failed: waiting again');
        await sleep(retryMs, signal);
        retryMs = Math.min(retryMs * 2, WAIT_RETRY_MAX_MS);
      }
    }
  }
}

/**
 * The run's task is seen ended: from now on no stop, kill or signal is taken
 * for it, and its grace timer is gone. Resolves once every signal already
 * sent has been answered, so none can reach what is next at its address.
 */
async function beginEnd(handle) {
  handle.ending = true;
  clearTimeout(handle.graceTimer);
  handle.graceTimer = null;
  await Promise.all([...handle.signals]);
}

/**
 * The outcome of a run whose process has ended, from what Wisp had asked of
 * it by then: a stop or a kill asked after the process ended (`endedAt`, when
 * containerd gives it) does not count.
 */
function outcomeOf(handle, endedAt) {
  const by = endedAt ? endedAt.getTime() : Infinity;
  if (handle.killAt !== null && handle.killAt <= by) return 'killed';
  if (handle.stopAt !== null && handle.stopAt <= by) return 'stopped';
  return 'exited';
}

/**
 * End a run whose task has ended (or is gone): its usage read, its task and
 * network removed, its record ended.
 */
async function endRun(handle, { outcome, exitCode, endedAt }) {
  await beginEnd(handle);
  const id = taskIdForMac(handle.mac);
  let usage = null;
  if (outcome !== 'interrupted') {
    usage = await readOneOffTaskUsage(id).catch((err) => {
      log().warn({ err: err?.message || err, runner: handle.runner, run: handle.run }, '[runners] reading a run\'s usage failed');
      return null;
    });
  }
  await removeOneOffTask(id).catch((err) => {
    log().warn({ err: err?.message || err, runner: handle.runner, run: handle.run }, '[runners] removing an ended run\'s task failed');
  });
  await recordEnd(handle, { outcome: outcome ?? outcomeOf(handle, endedAt), exitCode, endedAt, usage, error: null });
}

/**
 * What every end does last: the run's name withdrawn, its folders that are
 * not kept deleted and what its kept ones hold made readable, its address
 * given back, its record ended.
 */
async function recordEnd(handle, { outcome, exitCode, endedAt = null, usage, error }) {
  handle.ending = true;
  clearTimeout(handle.graceTimer);
  handle.graceTimer = null;
  try {
    await deregisterAddress(mdnsKey(handle.runner, handle.run));
  } catch (err) {
    log().warn({ err: err?.message || err, runner: handle.runner, run: handle.run }, '[runners] withdrawing a run\'s .local name failed');
  }
  // Before the record ends: a run seen ended holds only what it keeps, and all of that can be fetched.
  const record = await readRun(handle.runner, handle.run).catch(() => null /* the runner was deleted meanwhile, or the record is broken: its folders go with its runner */);
  if (record) await settleFolders(handle.runner, handle.run, record.folders);
  try {
    await updateRun(handle.runner, handle.run, (r) => {
      return {
        ...r,
        state: 'ended',
        outcome,
        exitCode: outcome === 'interrupted' ? null : exitCode,
        error,
        endedAt: (endedAt ?? new Date()).toISOString(),
        usage,
        mdnsHostname: null,
      };
    });
  } catch (err) {
    // The runner was deleted meanwhile: its records are gone with it.
    if (err?.code !== 'RUNNER_RUN_NOT_FOUND') {
      log().error({ err: err?.message || err, runner: handle.runner, run: handle.run }, '[runners] recording a run\'s end failed');
    }
  }
  letGo(handle);
}

/** Drop the run's handle: its address is free, and what waited for its end goes on. */
function letGo(handle) {
  handles.delete(keyOf(handle.runner, handle.run));
  if (handles.size === 0) stopAddressProbe();
  handle.markEnded();
  announceRunner(handle.runner);
}

/**
 * Stop following a run whose record cannot be read, or is gone: nothing could be written
 * of it. What containerd holds of it stays, its process on if it is, for its runner's
 * delete to end (endUnfollowedRunsOf).
 */
async function stopFollowing(handle, err) {
  await beginEnd(handle);
  log().error({ err: err?.message || err, runner: handle.runner, run: handle.run }, '[runners] a run\'s record cannot be read or is gone: it is no longer followed');
  letGo(handle);
}

/** Delete the run's folders that are not kept, and make what the kept ones hold readable; what fails is logged. */
async function settleFolders(runner, run, folders = []) {
  for (const f of folders) {
    const dir = runFolderPath(runner, run, f.name);
    if (!f.keep) {
      await removeTree(dir).catch((err) => {
        log().warn({ err: err?.message || err, runner, run, folder: f.name }, '[runners] deleting a folder that is not kept failed');
      });
      continue;
    }
    // One line a folder, however many of its entries could not be opened.
    let count = 0;
    let first = null;
    await openForReading(dir, (path, err) => {
      count += 1;
      first ??= { path, err: err?.message || err };
    });
    if (count > 0) {
      log().warn({ ...first, count, runner, run, folder: f.name }, '[runners] a kept folder has entries that could not be made readable');
    }
  }
}

// ── Stop and kill ──────────────────────────────────────────────────────

function notOn(runner, run) {
  return createAppError('RUNNER_RUN_NOT_ON', `Run "${run}" of "${runner}" has ended`);
}

/**
 * Send `signal` to the run's task, unless its end has begun: the signal is
 * tracked until containerd answers it, and the task is removed only after
 * (beginEnd), so it can only reach this run's own task.
 */
function signalRun(handle, signal) {
  if (handle.ending || handle.detached || !handle.mac) return Promise.resolve();
  const sent = signalOneOffTask(taskIdForMac(handle.mac), signal);
  const tracked = sent
    .catch(() => { /* the caller of signalRun gets the failure: this copy only says when it is answered */ })
    .finally(() => handle.signals.delete(tracked));
  handle.signals.add(tracked);
  return sent;
}

/**
 * SIGTERM now, SIGKILL once the run's grace has passed if it is still on;
 * `remainingMs` arms the SIGKILL only, for a stop asked before a restart of Wisp.
 */
async function sendStop(handle, { remainingMs } = {}) {
  if (handle.ending || handle.stopSent) return;
  handle.stopSent = true;
  clearTimeout(handle.graceTimer);
  const ms = remainingMs ?? handle.stopGraceSeconds * 1000;
  handle.graceTimer = setTimeout(() => {
    handle.graceTimer = null;
    signalRun(handle, 'SIGKILL').catch((err) => {
      log().warn({ err: err?.message || err, runner: handle.runner, run: handle.run }, '[runners] the SIGKILL after a stop\'s grace failed');
    });
  }, Math.max(0, ms));
  if (remainingMs === undefined) await signalRun(handle, 'SIGTERM');
}

/** The run's handle, if it is on and its end has not begun; RUNNER_RUN_NOT_ON otherwise. */
function handleOn(runner, run) {
  assertTakingRunCommands();
  const handle = handles.get(keyOf(runner, run));
  if (!handle || handle.ending) throw notOn(runner, run);
  return handle;
}

/**
 * Ask a run to stop: SIGTERM, then SIGKILL after the `stopGraceSeconds` its
 * record carries from its start. A run still starting is cut, and ends
 * `stopped`. A stop of a run that is stopping or being killed changes
 * nothing. RUNNER_RUN_NOT_ON once its end has begun.
 */
export async function stopRun(runner, run) {
  const handle = handleOn(runner, run);
  if (handle.stopAt !== null || handle.killAt !== null) return;
  handle.stopAt = Date.now();
  const requestedAt = new Date(handle.stopAt).toISOString();
  // A run whose end was recorded meanwhile keeps its record as it ended.
  await updateRun(runner, run, (r) => (r.state === 'ended' ? r : { ...r, stopRequestedAt: requestedAt }));
  announceRunner(runner, { list: false });
  if (handle.phase === 'starting') {
    handle.abort.abort(new Error('The run was stopped while it started'));
    return;
  }
  await sendStop(handle);
}

/**
 * Kill a run, now: SIGKILL. Ends a stop's wait. A run still starting is cut,
 * and ends `killed`. RUNNER_RUN_NOT_ON once its end has begun.
 */
export async function killRun(runner, run) {
  const handle = handleOn(runner, run);
  killHandle(handle);
  if (handle.phase === 'running') await signalRun(handle, 'SIGKILL');
}

function killHandle(handle) {
  if (handle.ending) return;
  handle.killAt ??= Date.now();
  clearTimeout(handle.graceTimer);
  handle.graceTimer = null;
  if (handle.phase === 'starting') {
    handle.abort.abort(new Error('The run was killed while it started'));
  }
}

/** How long a runner's delete waits for a process it killed to end: well past the longest wait between two looks at a run. */
const KILLED_END_WAIT_MS = 120_000;

const stillOn = (runner, run) => createAppError('CONTAINERD_ERROR', `The run "${run}" of "${runner}" is still on after it was killed: delete the runner again`);

/** Resolve once the run whose process was killed has ended; throw when its end has not begun within the wait. One that has begun comes to its end by itself. */
async function killedRunEnded(handle) {
  const waited = new AbortController();
  await Promise.race([handle.ended, sleep(KILLED_END_WAIT_MS, waited.signal)]);
  waited.abort();
  if (!handle.ending) throw stillOn(handle.runner, handle.run);
  await handle.ended;
}

/**
 * Kill every run of `runner` that is on, as its delete does, and resolve once
 * each has ended: those Wisp follows, then any containerd holds besides. Throws
 * when a process is still on after its kill; its run is followed as before.
 */
export async function endRunsOf(runner) {
  const own = runHandlesOf(runner);
  const withProcess = new Set();
  for (const handle of own) {
    killHandle(handle);
    if (handle.phase === 'running') {
      withProcess.add(handle);
      await signalRun(handle, 'SIGKILL').catch((err) => {
        log().warn({ err: err?.message || err, runner, run: handle.run }, '[runners] killing a run of a deleted runner failed');
      });
    }
  }
  // A start that was cut ends by itself, after the step it is in, however long that one
  // takes (a large input being unpacked): only a process is waited for with a limit.
  await Promise.all(own.map((handle) => (withProcess.has(handle) ? killedRunEnded(handle) : handle.ended)));
  await endUnfollowedRunsOf(runner);
}

/** How long to wait for a start to leave an address it found taken. */
const ADDRESS_RETRY_MS = 100;

/**
 * End what containerd holds of `runner`'s runs once those Wisp follows have ended, found
 * by their labels: a run whose record could not be read when Wisp started is on, and has
 * no handle. Throws when one is still on after its kill, all it has in containerd left
 * for the next delete to find; what else could not be removed is left to the sweep of
 * Wisp's next start.
 */
async function endUnfollowedRunsOf(runner) {
  for (const { id, labels } of await listOneOffTasks()) {
    if (labels[RUNNER_LABEL] !== runner) continue;
    const isStillHere = async () => (await getOneOffTaskLabels(id))?.[RUNNER_LABEL] === runner;
    // Another runner's start can be at the address: it finds the container there, and goes on to the next one.
    while (isAddressHeld(id) && await isStillHere()) await sleep(ADDRESS_RETRY_MS);
    await sweepAddress(id, async () => {
      if (!(await isStillHere())) return;
      log().info({ task: id, runner, run: labels[RUN_LABEL] }, '[runners] ending a run of a deleted runner that Wisp does not follow');
      await removeOneOffTask(id).catch((err) => {
        log().warn({ err: err?.message || err, task: id, runner, run: labels[RUN_LABEL] }, '[runners] removing a run of a deleted runner failed');
      });
      if (await isTaskOn(id)) {
        throw stillOn(runner, labels[RUN_LABEL]);
      }
    });
  }
}

// ── At Wisp's start and stop ───────────────────────────────────────────

/**
 * Follow a run recorded as `running` that Wisp did not start in this
 * process: its address held again, its name published again, a stop's grace
 * armed again for what is left of it, and its end waited for — or recorded at
 * once, when its task ended while Wisp was down or is gone. Needs no
 * containerd: with it down, the wait for the end asks again until it answers.
 */
export async function adoptRun(runner, record) {
  const handle = newHandle(runner, record.name, {
    phase: 'running', mac: record.network.mac, stopGraceSeconds: record.stopGraceSeconds,
  });
  if (record.stopRequestedAt) {
    handle.stopAt = Date.parse(record.stopRequestedAt);
    const remainingMs = handle.stopAt + record.stopGraceSeconds * 1000 - Date.now();
    sendStop(handle, { remainingMs }).catch(() => { /* the timer only arms: nothing is sent now */ });
  }
  await followAgain(handle, record);
}

/** Publish the name of a run that Wisp did not start in this process, and follow it to its end in the background. */
async function followAgain(handle, record) {
  if (record.network.ip || record.network.ip6) {
    await publishRunName(handle.runner, handle.run, record.network.ip, record.network.ip6);
  }
  ensureAddressProbe();
  followToEnd(handle).catch((err) => {
    log().error({ err: err?.message || err, runner: handle.runner, run: handle.run }, '[runners] following an adopted run threw');
  });
}

/**
 * Hold a run recorded as `starting` that Wisp did not start in this process
 * (Wisp stopped while it started): it is on, and keeps its address, until
 * containerd says how far its start got. A stop or a kill meanwhile is carried
 * out then. Resolves once it is settled, or at once with containerd down: it is
 * asked about again, as the end of a run that is followed.
 */
export async function adoptCutStart(runner, record) {
  const handle = newHandle(runner, record.name, {
    mac: record.network.mac, stopGraceSeconds: record.stopGraceSeconds,
    stopAt: record.stopRequestedAt ? Date.parse(record.stopRequestedAt) : null,
  });
  await settleOrAskAgain(handle, WAIT_RETRY_MIN_MS);
}

/**
 * Settle a cut start. A task of its own that was started (it runs, or
 * it has exited since) means the start got that far: the run is recorded
 * `running` and followed, as any run on at a restart (docs/specs/RUNNERS.md, A
 * run). Otherwise (no task, or one made and never started) what its launch made
 * is removed (a container at its address that is not its own is left), and it
 * ends `interrupted`, or as it was asked to.
 */
async function settleCutStart(handle) {
  // Not connected: refused at once. A call to a containerd that hangs would hold Wisp's start for its whole deadline.
  assertContainerdConnected();
  const { runner, run } = handle;
  const id = handle.mac ? taskIdForMac(handle.mac) : null;
  const labels = id ? await getOneOffTaskLabels(id) : null;
  const own = labels?.[RUNNER_LABEL] === runner && labels?.[RUN_LABEL] === run;
  const task = own ? await getOneOffTask(id) : null;
  if (handle.detached) return;
  if (task?.status === 'RUNNING' || task?.status === 'STOPPED') {
    noteTaskOn(handle, task.pid);
    const { ip, ip6 } = task.status === 'RUNNING' ? await readAddresses(task.pid) : { ip: null, ip6: null };
    const mdnsHostname = ip || ip6 ? `${sanitizeHostname(`${runner}-${run}`)}.local` : null;
    const running = await updateRun(runner, run, (r) => ({
      ...r, state: 'running', network: { ...r.network, ip, ip6 }, mdnsHostname,
    }));
    log().info({ runner, run, task: task.status }, '[runners] a run Wisp stopped while it started had started: followed as running');
    announceRunner(runner);
    await followAgain(handle, running);
    if (task.status === 'STOPPED') return;
    await carryOutAsked(handle).catch((err) => {
      log().warn({ err: err?.message || err, runner, run }, '[runners] signalling a run asked to end before it was followed failed');
    });
    return;
  }
  await removeOwnTask(handle, 'removing what a cut start made');
  await recordEnd(handle, { outcome: askedOutcome(handle) ?? 'interrupted', exitCode: null, usage: null, error: null });
}

/** Settle a cut start; when containerd does not answer, ask again in the background, with a backoff. One that has no record to settle is no longer followed. */
async function settleOrAskAgain(handle, retryMs) {
  if (handle.detached) return;
  try {
    await settleCutStart(handle);
  } catch (err) {
    if (handle.detached) return;
    if (isRecordUnreadable(err) || err?.code === 'RUNNER_RUN_NOT_FOUND') {
      await stopFollowing(handle, err);
      return;
    }
    log().warn({ err: err?.message || err, runner: handle.runner, run: handle.run }, '[runners] telling how far a cut start got failed: asking again');
    sleep(retryMs, handle.abort.signal).then(() => settleOrAskAgain(handle, Math.min(retryMs * 2, WAIT_RETRY_MAX_MS)));
  }
}

/**
 * Remove what ended runs left in containerd and the netns, when an end could
 * not remove it. A run's container is removed only as isLeftoverOfEndedRun says;
 * a netns `run-…` only when no containerd container and no Wisp container holds
 * its name. Runs can start meanwhile: see sweepAddress.
 * @param {{ signal: AbortSignal }} opts - Wisp is stopping: the rest is left for its next start
 */
export async function sweepRunLeftovers({ signal }) {
  for (const { id, labels } of await listOneOffTasks()) {
    if (signal.aborted) return;
    if (!labels[RUNNER_LABEL]) continue;
    await sweepAddress(id, async () => {
      if (!(await isLeftoverOfEndedRun(id, labels))) {
        log().warn({ task: id, runner: labels[RUNNER_LABEL], run: labels[RUN_LABEL] }, '[runners] a run\'s container that Wisp does not follow is left: its task runs, or its run is not known to have ended');
        return;
      }
      log().info({ task: id, runner: labels[RUNNER_LABEL], run: labels[RUN_LABEL] }, '[runners] removing what an ended run left');
      await removeOneOffTask(id).catch((err) => {
        log().warn({ err: err?.message || err, task: id }, '[runners] removing what an ended run left failed');
      });
    });
  }
  for (const id of await listStrayOneOffNetns(TASK_ID_PREFIX)) {
    if (signal.aborted) return;
    await sweepAddress(id, async () => {
      log().info({ netns: id }, '[runners] removing the netns an ended run left');
      await removeOneOffTask(id).catch((err) => {
        log().warn({ err: err?.message || err, netns: id }, '[runners] removing the netns an ended run left failed');
      });
    });
  }
}

/**
 * Look at, and remove, what is at the address of task `id`, unless a run that
 * is on holds it: what was listed there may have made room for that run's since.
 * No run takes the address until this is done.
 */
async function sweepAddress(id, sweep) {
  if (isAddressHeld(id)) return;
  sweeping.add(id);
  try {
    await sweep();
  } finally {
    sweeping.delete(id);
  }
}

/**
 * Wisp is stopping: stop following every run and leave each on; a launch in
 * progress is cut and left for the next start of Wisp to account for. From
 * here no start, stop or kill is taken (SHUTTING_DOWN).
 */
export function detachRuns() {
  shuttingDown = true;
  stopAddressProbe();
  for (const handle of handles.values()) {
    handle.detached = true;
    clearTimeout(handle.graceTimer);
    handle.graceTimer = null;
    handle.abort.abort(new Error('Wisp is stopping'));
  }
  handles.clear();
}

// ── Addresses ──────────────────────────────────────────────────────────

function ensureAddressProbe() {
  if (probeTimer) return;
  probeTimer = setInterval(() => {
    probeAddresses().catch((err) => log().warn({ err: err?.message || err }, '[runners] address probe failed'));
  }, ADDRESS_PROBE_MS);
  probeTimer.unref?.();
}

function stopAddressProbe() {
  clearInterval(probeTimer);
  probeTimer = null;
}

/** Read each running run's addresses again; a change goes into its record and its .local name. */
async function probeAddresses() {
  for (const handle of [...handles.values()]) {
    if (handle.phase !== 'running' || !handle.pid) continue;
    const { ip, ip6 } = await readAddresses(handle.pid);
    if (!ip && !ip6) continue;
    const current = await readRun(handle.runner, handle.run).catch(() => null /* the run or its runner is gone: nothing to probe */);
    if (!current || current.state !== 'running') continue;
    if ((current.network.ip === ip || !ip) && (current.network.ip6 === ip6 || !ip6)) continue;
    await updateRun(handle.runner, handle.run, (r) => ({
      ...r, network: { ...r.network, ip: ip ?? r.network.ip, ip6: ip6 ?? r.network.ip6 },
    })).catch(() => { /* the run ended meanwhile */ });
    await publishRunName(handle.runner, handle.run, ip ?? current.network.ip, ip6 ?? current.network.ip6);
    announceRunner(handle.runner, { list: false });
  }
}

/** The size of a run's log, in bytes. */
export async function runLogSize(runner, run) {
  try {
    return (await stat(runLogPath(runner, run))).size;
  } catch {
    return 0; // no log file yet: an empty log
  }
}

