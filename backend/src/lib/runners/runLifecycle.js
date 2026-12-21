/**
 * A run from its start to its end (docs/specs/RUNNERS.md, A run): naming it,
 * launching its task (folders, image, network), following it to its end, the
 * stop and the kill, and what its end does — the task, the netns, the lease
 * and its name gone, its folders that are not kept deleted, its record
 * ended. The task is a containerManager one-off task; everything Wisp keeps
 * of a run is in its record.
 *
 * Every run that is on has a handle here: the pool addresses the runs hold
 * are the handles', and the end of each is followed by a wait on its task
 * (retried with a backoff when containerd goes away), never by a sleep. A
 * restart of Wisp drops the handles and leaves the runs on; the boot's
 * reconcile (runnerBoot.js) makes them again.
 */
import { mkdir, open, stat } from 'node:fs/promises';

import { createAppError, errorBody } from '../appErrors.js';
import { log } from '../log.js';
import {
  getImageDigest, startOneOffTask, getOneOffTaskLabels, getOneOffTask, waitForOneOffTask,
  signalOneOffTask, readOneOffTaskUsage, removeOneOffTask,
} from '../containerManager/index.js';
import {
  getDefaultContainerParentBridge, ipv4CidrFromProcFibTrie, ipv6GlobalCidrFromProcIfInet6,
} from '../networking/index.js';
import { registerAddress, deregisterAddress, sanitizeHostname, stripCidr } from '../mdns/index.js';
import { announceRunner } from './runnerEvents.js';
import { pickRunName } from './runnerNames.js';
import { firstFreeMac, readMachineId, taskIdForMac } from './macPool.js';
import { runEnv } from './runnerRecord.js';
import {
  listRunNames, makeRunDir, writeRun, updateRun, readRun, runDir, runLogPath, runFolderPath, removeTree,
} from './runnerStore.js';

/** The label of a run's containerd container naming its runner, and its run. */
const RUNNER_LABEL = 'wisp.runner';
const RUN_LABEL = 'wisp.run';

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
 * @property {string | null} bridge
 * @property {number} pid
 * @property {'stop' | 'kill' | 'delete' | null} intent - why Wisp is ending it, if it is
 * @property {AbortController} abort - cuts the launch, and the end wait
 * @property {ReturnType<typeof setTimeout> | null} graceTimer
 * @property {boolean} detached - Wisp is shutting down: leave the run on
 * @property {Promise<void>} ended - settles once the run's end is recorded
 * @property {() => void} markEnded
 */

/** "runner/run" → its handle */
const handles = new Map();

let probeTimer = null;

const keyOf = (runner, run) => `${runner}/${run}`;
const mdnsKey = (runner, run) => `runner/${runner}/${run}`;

function newHandle(runner, run, fields = {}) {
  let markEnded;
  const ended = new Promise((resolve) => { markEnded = resolve; });
  const handle = {
    runner, run, phase: 'starting', mac: null, bridge: null, pid: 0, intent: null,
    abort: new AbortController(), graceTimer: null, detached: false, ended, markEnded, ...fields,
  };
  handles.set(keyOf(runner, run), handle);
  return handle;
}

/** The MACs the runs that are on hold. */
function heldMacs() {
  const macs = new Set();
  for (const h of handles.values()) if (h.mac) macs.add(h.mac);
  return macs;
}

/** The handles of a runner's runs that are on. */
export function runHandlesOf(runner) {
  return [...handles.values()].filter((h) => h.runner === runner);
}

/** Whether the run has a handle: it is on, as Wisp follows it. */
export function isRunOn(runner, run) {
  return handles.has(keyOf(runner, run));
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
    folders: (runner.folders ?? []).map((f) => ({ name: f.name, containerPath: f.containerPath, keep: f.keep === true })),
    env: env ?? {},
    input: input ? { sizeBytes: input.sizeBytes } : null,
    network: { interface: runner.network?.interface ?? null, mac: null, ip: null, ip6: null },
    mdnsHostname: null,
    usage: null,
    outputFetchedAt: null,
  };
}

/**
 * Name a run of `runner` (its record as read under the caller's hold) and
 * write its record, `starting`; then launch it in the background. Answers
 * the run's name once the record is written: what follows is in the record.
 * An `input` fills the run's folders as the launch's first step
 * (`extract(folderDir)`), and is let go of (`discard()`) once the launch is
 * done with it, however it ends.
 * @param {object} runner - runner.json
 * @param {{ label?: string, env?: Record<string, string>, input?: { sizeBytes: number, extract: (folderDir: (folder: string) => string) => Promise<void>, discard: () => Promise<void> } | null }} start
 * @returns {Promise<string>}
 */
export async function createRun(runner, start) {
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
  const handle = newHandle(runner.name, name);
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
  await input.extract((folder) => runFolderPath(handle.runner, handle.run, folder));
  await input.discard();
}

/**
 * Start the run's task under the pool's first free address. An id containerd
 * holds for a run of Wisp's that is not on is a leftover of an end that
 * could not remove it: removed, and the address taken. One that is not
 * Wisp's run is passed over for the next address.
 */
async function startUnderPoolMac(handle, opts) {
  const machineId = await readMachineId();
  const passedOver = new Set();
  for (;;) {
    const taken = new Set([...heldMacs(), ...passedOver]);
    const mac = firstFreeMac(machineId, taken);
    handle.mac = mac;
    const id = taskIdForMac(mac);
    await updateRun(handle.runner, handle.run, (r) => ({ ...r, network: { ...r.network, mac } }));
    try {
      return await startOneOffTask({ ...opts, id, mac });
    } catch (err) {
      if (err?.code !== 'CONTAINER_EXISTS') throw err;
      const labels = await getOneOffTaskLabels(id);
      if (labels?.[RUNNER_LABEL]) {
        log().warn({ task: id, runner: labels[RUNNER_LABEL], run: labels[RUN_LABEL] }, '[runners] removing the leftover task of an ended run, to reuse its address');
        await removeOneOffTask(id, { bridge: opts.bridge });
        continue;
      }
      log().warn({ task: id }, '[runners] a containerd container not of a run holds this pool address\'s id: the next address is taken');
      passedOver.add(mac);
      handle.mac = null;
    }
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
  const bridge = record.network.interface ?? await getDefaultContainerParentBridge();
  if (!bridge) throw createAppError('CONFIG_ERROR', 'The runner names no bridge, and the host has no default bridge');
  handle.bridge = bridge;
  await updateRun(handle.runner, handle.run, (r) => ({ ...r, imageDigest, network: { ...r.network, interface: bridge } }));
  signal.throwIfAborted();
  await makeFolders(handle, record, input);
  signal.throwIfAborted();
  const { pid, ip } = await startUnderPoolMac(handle, {
    image: record.image,
    command: record.command,
    env: runEnv(runner.env, record.env),
    hostname: handle.run,
    cpuLimit: record.cpuLimit,
    memoryLimitMiB: record.memoryLimitMiB,
    binds: record.folders.map((f) => ({
      name: f.name, containerPath: f.containerPath, source: runFolderPath(handle.runner, handle.run, f.name),
    })),
    bridge,
    logPath: runLogPath(handle.runner, handle.run),
    labels: { [RUNNER_LABEL]: handle.runner, [RUN_LABEL]: handle.run },
    signal,
  });
  handle.pid = pid;
  handle.phase = 'running';
  const ip4 = stripCidr(ip) || null;
  const { ip6 } = await readAddresses(pid);
  const mdnsHostname = await publishRunName(handle.runner, handle.run, ip4, ip6);
  await updateRun(handle.runner, handle.run, (r) => ({
    ...r, state: 'running', network: { ...r.network, ip: ip4, ip6 }, mdnsHostname,
  }));
  announceRunner(handle.runner);
  ensureAddressProbe();
  // A stop or a kill that came while the task was being made: carried out now.
  if (handle.intent === 'kill' || handle.intent === 'delete') await signalOneOffTask(taskIdForMac(handle.mac), 'SIGKILL');
  else if (handle.intent === 'stop') await sendStop(handle, runner.stopGraceSeconds);
}

/**
 * The end of a run whose launch failed or was cut: what it made removed,
 * its outcome `failed` with the error, or `stopped` / `killed` when a stop or
 * a kill cut it.
 */
async function endUnstarted(handle, err) {
  const outcome = handle.intent === 'stop' ? 'stopped' : handle.intent ? 'killed' : 'failed';
  if (outcome === 'failed') {
    log().warn({ err: err?.message || err, code: err?.code, runner: handle.runner, run: handle.run }, '[runners] a run failed to start');
  }
  if (handle.mac && handle.bridge) {
    await removeOneOffTask(taskIdForMac(handle.mac), { bridge: handle.bridge }).catch((cleanupErr) => {
      log().warn({ err: cleanupErr?.message || cleanupErr, runner: handle.runner, run: handle.run }, '[runners] removing a failed start\'s task failed');
    });
  }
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

/** The outcome of a run whose process has ended: why Wisp ended it, if it did. */
function outcomeOf(handle, record) {
  if (handle.intent === 'kill' || handle.intent === 'delete') return 'killed';
  if (handle.intent === 'stop' || record.stopRequestedAt) return 'stopped';
  return 'exited';
}

/**
 * End a run whose task has ended (or is gone): its usage read, its task and
 * network removed, its record ended.
 */
async function endRun(handle, { outcome, exitCode, endedAt }) {
  const id = taskIdForMac(handle.mac);
  let usage = null;
  if (outcome !== 'interrupted') {
    usage = await readOneOffTaskUsage(id).catch((err) => {
      log().warn({ err: err?.message || err, runner: handle.runner, run: handle.run }, '[runners] reading a run\'s usage failed');
      return null;
    });
  }
  await removeOneOffTask(id, { bridge: handle.bridge }).catch((err) => {
    log().warn({ err: err?.message || err, runner: handle.runner, run: handle.run }, '[runners] removing an ended run\'s task failed');
  });
  await recordEnd(handle, { outcome, exitCode, endedAt, usage, error: null });
}

/**
 * What every end does last: the run's name withdrawn, its folders that are
 * not kept deleted, its address given back, its record ended.
 */
async function recordEnd(handle, { outcome, exitCode, endedAt = null, usage, error }) {
  clearTimeout(handle.graceTimer);
  handle.graceTimer = null;
  try {
    await deregisterAddress(mdnsKey(handle.runner, handle.run));
  } catch (err) {
    log().warn({ err: err?.message || err, runner: handle.runner, run: handle.run }, '[runners] withdrawing a run\'s .local name failed');
  }
  // The folders go before the record ends: a run seen ended holds only what it keeps.
  const record = await readRun(handle.runner, handle.run).catch(() => null /* the runner was deleted meanwhile */);
  if (record) await removeUnkeptFolders(handle.runner, handle.run, record.folders);
  try {
    await updateRun(handle.runner, handle.run, (r) => {
      const finalOutcome = outcome ?? outcomeOf(handle, r);
      return {
        ...r,
        state: 'ended',
        outcome: finalOutcome,
        exitCode: finalOutcome === 'interrupted' ? null : exitCode,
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
  handles.delete(keyOf(handle.runner, handle.run));
  if (handles.size === 0) stopAddressProbe();
  handle.markEnded();
  announceRunner(handle.runner);
}

/** Delete the run's folders that are not kept; one that cannot be is logged. */
async function removeUnkeptFolders(runner, run, folders = []) {
  for (const f of folders) {
    if (f.keep) continue;
    await removeTree(runFolderPath(runner, run, f.name)).catch((err) => {
      log().warn({ err: err?.message || err, runner, run, folder: f.name }, '[runners] deleting a folder that is not kept failed');
    });
  }
}

// ── Stop and kill ──────────────────────────────────────────────────────

function notOn(runner, run) {
  return createAppError('RUNNER_RUN_NOT_ON', `Run "${run}" of "${runner}" has ended`);
}

/** SIGTERM now, SIGKILL after `graceSeconds` if the run is still on. */
async function sendStop(handle, graceSeconds, { remainingMs } = {}) {
  clearTimeout(handle.graceTimer);
  const ms = remainingMs ?? graceSeconds * 1000;
  handle.graceTimer = setTimeout(() => {
    handle.graceTimer = null;
    signalOneOffTask(taskIdForMac(handle.mac), 'SIGKILL').catch((err) => {
      log().warn({ err: err?.message || err, runner: handle.runner, run: handle.run }, '[runners] the SIGKILL after a stop\'s grace failed');
    });
  }, Math.max(0, ms));
  if (remainingMs === undefined) await signalOneOffTask(taskIdForMac(handle.mac), 'SIGTERM');
}

/**
 * Ask a run to stop: SIGTERM, then SIGKILL after the runner's
 * `stopGraceSeconds`. A run still starting is cut, and ends `stopped`. A stop
 * of a run that is stopping changes nothing. RUNNER_RUN_NOT_ON once it has ended.
 */
export async function stopRun(runner, run) {
  const handle = handles.get(keyOf(runner.name, run));
  if (!handle) throw notOn(runner.name, run);
  if (handle.intent) return;
  handle.intent = 'stop';
  await updateRun(runner.name, run, (r) => ({ ...r, stopRequestedAt: new Date().toISOString() }));
  announceRunner(runner.name, { list: false });
  if (handle.phase === 'starting') {
    handle.abort.abort(new Error('The run was stopped while it started'));
    return;
  }
  await sendStop(handle, runner.stopGraceSeconds);
}

/**
 * Kill a run, now: SIGKILL. Ends a stop's wait. A run still starting is cut,
 * and ends `killed`. RUNNER_RUN_NOT_ON once it has ended.
 */
export async function killRun(runner, run) {
  const handle = handles.get(keyOf(runner.name, run));
  if (!handle) throw notOn(runner.name, run);
  killHandle(handle, 'kill');
  if (handle.phase === 'running') await signalOneOffTask(taskIdForMac(handle.mac), 'SIGKILL');
}

function killHandle(handle, intent) {
  handle.intent = intent;
  clearTimeout(handle.graceTimer);
  handle.graceTimer = null;
  if (handle.phase === 'starting') {
    handle.abort.abort(new Error('The run was killed while it started'));
  }
}

/**
 * Kill every run of `runner` that is on, as its delete does, and resolve once
 * each has ended.
 */
export async function endRunsOf(runner) {
  const own = runHandlesOf(runner);
  for (const handle of own) {
    killHandle(handle, 'delete');
    if (handle.phase === 'running') {
      await signalOneOffTask(taskIdForMac(handle.mac), 'SIGKILL').catch((err) => {
        log().warn({ err: err?.message || err, runner, run: handle.run }, '[runners] killing a run of a deleted runner failed');
      });
    }
  }
  await Promise.all(own.map((h) => h.ended));
}

// ── At Wisp's start and stop ───────────────────────────────────────────

/**
 * Follow a run recorded as `running` that Wisp did not start in this
 * process: its address held again, its name published again, a stop's grace
 * armed again for what is left of it, and its end waited for — or recorded at
 * once, when its task ended while Wisp was down or is gone.
 */
export async function adoptRun(runnerRecord, record) {
  const handle = newHandle(runnerRecord.name, record.name, {
    phase: 'running', mac: record.network.mac, bridge: record.network.interface,
  });
  if (record.stopRequestedAt) {
    handle.intent = 'stop';
    const remainingMs = Date.parse(record.stopRequestedAt) + runnerRecord.stopGraceSeconds * 1000 - Date.now();
    sendStop(handle, runnerRecord.stopGraceSeconds, { remainingMs }).catch(() => { /* the timer only arms: nothing is sent now */ });
  }
  if (record.network.ip || record.network.ip6) {
    await publishRunName(handle.runner, handle.run, record.network.ip, record.network.ip6);
  }
  ensureAddressProbe();
  followToEnd(handle).catch((err) => {
    log().error({ err: err?.message || err, runner: handle.runner, run: handle.run }, '[runners] following an adopted run threw');
  });
}

/**
 * End a run recorded as `starting` that Wisp did not start in this process
 * (a restart of Wisp cut its launch): whatever its launch made removed, its
 * outcome `interrupted`.
 */
export async function endCutLaunch(runnerRecord, record) {
  const handle = newHandle(runnerRecord.name, record.name, {
    mac: record.network.mac, bridge: record.network.interface,
  });
  if (handle.mac && handle.bridge) {
    await removeOneOffTask(taskIdForMac(handle.mac), { bridge: handle.bridge }).catch((err) => {
      log().warn({ err: err?.message || err, runner: handle.runner, run: handle.run }, '[runners] removing a cut launch\'s task failed');
    });
  }
  await recordEnd(handle, { outcome: 'interrupted', exitCode: null, usage: null, error: null });
}

/**
 * Wisp is stopping: stop following every run and leave each on. The next
 * start's reconcile follows them again.
 */
export function detachRuns() {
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

