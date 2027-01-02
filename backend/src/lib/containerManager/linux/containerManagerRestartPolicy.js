/**
 * Restart policy: applies `container.json` `restartPolicy` when a container's main
 * process exits on its own. What each policy does, the waits between restarts and
 * `scheduledRestart`: docs/specs/CONTAINERS-LIFECYCLE.md, Restart policy.
 *
 * containerd's `/tasks/exit` events arrive from containerManagerList.js. An exit
 * Wisp causes is skipped: those paths call `noteIntentionalStop(name, pid)` before
 * signalling, and the match is by pid, so a late exit event of the previous task
 * can't be mistaken for a crash of the next one.
 *
 * When the timer fires, the attempt holds the container's operation lock
 * (containerOperationGuard.js) to its end and reads the current state again under
 * it: a container deleted, switched to `never` or started meanwhile is left alone.
 */
import { containerState } from './containerManagerConnection.js';
import { readContainerConfig } from './containerManagerConfigIo.js';
import { isContainerRecordUnreadable } from '../containerManagerShared.js';
import { tryAcquireOperationLock } from './containerOperationGuard.js';
import { closeEndedRun } from './containerManagerRunEnd.js';
import { timestampToDate } from './containerTask.js';
import { deregisterServicesForContainer } from '../../mdns/index.js';
import { getTaskState } from './containerManagerLifecycle.js';
import { startContainer } from './containerManagerStart.js';
import {
  RESTART_POLICIES, intentionalStopPids, pendingRestarts, backoffState, fireScheduledRestartChange, cancelPendingRestart,
} from './containerManagerRestartState.js';

const DEFAULT_RESTART_POLICY = 'unless-stopped';

const INITIAL_DELAY_MS = 1000;
const MAX_DELAY_MS = 5 * 60 * 1000;
const RESET_AFTER_MS = 60 * 1000;

function log() {
  return containerState.logger;
}

function policyRestarts(policy, exitStatus) {
  if (policy === 'unless-stopped' || policy === 'always') return true;
  if (policy === 'on-failure') return exitStatus !== 0;
  return false;
}

function scheduleRestart(name, exitStatus, policy, reason) {
  if (pendingRestarts.has(name)) return;
  let state = backoffState.get(name);
  // Judged at an exit only: a deferred or failed attempt is no run at all, and
  // lastStartAt still dates from the run before it.
  if (reason === 'exit' && state && state.lastStartAt != null && Date.now() - state.lastStartAt >= RESET_AFTER_MS) {
    state = null;
  }
  if (!state) {
    state = { nextDelayMs: INITIAL_DELAY_MS, attempt: 0, lastStartAt: null };
    backoffState.set(name, state);
  }
  const delayMs = state.nextDelayMs;
  state.nextDelayMs = Math.min(delayMs * 2, MAX_DELAY_MS);
  state.attempt += 1;
  const attempt = state.attempt;

  const timer = setTimeout(() => {
    pendingRestarts.delete(name);
    fireScheduledRestartChange(name);
    // Taken synchronously as the timer fires: an operation that cancels the
    // pending restart (Stop, Kill, Start, Delete, Rename, restore) either
    // already did so or now finds the lock held.
    const release = tryAcquireOperationLock(name, 'restart-policy start');
    if (!release) {
      log()?.info?.({ container: name, attempt }, 'Restart-policy restart deferred: another operation on the container is in progress');
      scheduleRestart(name, exitStatus, policy, 'busy');
      return;
    }
    runRestart(name, exitStatus, attempt)
      .catch((err) => {
        log()?.warn?.({ err: err?.message || String(err), container: name }, 'Restart-policy restart threw');
      })
      .finally(release);
  }, delayMs);
  timer.unref?.();
  pendingRestarts.set(name, { timer, exitStatus, attempt, at: Date.now() + delayMs });
  fireScheduledRestartChange(name);

  log()?.info?.(
    { container: name, exitCode: exitStatus, policy, attempt, delayMs, trigger: reason },
    'Container exited — restart scheduled by restart policy',
  );
}

async function runRestart(name, exitStatus, attempt) {
  let config;
  try {
    config = await readContainerConfig(name);
  } catch (err) {
    backoffState.delete(name);
    if (isContainerRecordUnreadable(err)) {
      log()?.warn?.({ container: name, err: err.message, detail: err.raw, attempt }, 'Restart-policy restart skipped: the container\'s configuration could not be read');
      return;
    }
    /* container.json gone — deleted (or deleted keeping files) while the restart was pending */
    log()?.info?.({ container: name, attempt }, 'Restart-policy restart skipped: container no longer exists');
    return;
  }
  const policy = config.restartPolicy ?? DEFAULT_RESTART_POLICY;
  if (!policyRestarts(policy, exitStatus)) {
    backoffState.delete(name);
    log()?.info?.({ container: name, policy, attempt }, 'Restart-policy restart skipped: policy changed');
    return;
  }

  const task = await getTaskState(name);
  const st = task ? task.status : null;
  if (st === 'RUNNING' || st === 'PAUSED' || st === 'PAUSING' || st === 'CREATED') {
    log()?.info?.({ container: name, state: st.toLowerCase(), attempt }, 'Restart-policy restart skipped: already started');
    return;
  }

  try {
    await startContainer(name);
    log()?.info?.({ container: name, policy, attempt }, 'Container restarted by restart policy');
  } catch (err) {
    if (err?.code === 'CONTAINER_ALREADY_RUNNING') return;
    if (err?.code === 'CONTAINER_NOT_FOUND') {
      backoffState.delete(name);
      log()?.info?.({ container: name, attempt }, 'Restart-policy restart skipped: container no longer exists');
      return;
    }
    log()?.warn?.(
      { err: err?.message || String(err), code: err?.code, container: name, attempt },
      'Restart-policy restart failed — retrying with backoff',
    );
    scheduleRestart(name, exitStatus, policy, 'start-failed');
  }
}

/**
 * What Wisp's own stops do for their task, done for a task that exited on its
 * own: drop its SRV/TXT services and close its log run, so it reads as ended.
 * Neither keeps the restart policy waiting: avahi may be slow, and another
 * operation may hold the container. Failures are logged, and the restart policy
 * applies either way.
 */
async function settleUnexpectedExit(name, exit) {
  try {
    const task = await getTaskState(name);
    if (task && Number(task.pid) !== exit.pid) {
      log()?.info?.({ container: name, pid: exit.pid, currentPid: Number(task.pid) }, 'Late exit event for an earlier task — run and services left as they are');
      return;
    }
  } catch (err) {
    log()?.warn?.({ err: err?.message || String(err), container: name }, 'Settling an unexpected exit failed');
    return;
  }
  deregisterServicesForContainer(name).catch((err) => {
    log()?.warn?.({ err: err?.message || String(err), container: name }, 'Deregistering services after an unexpected exit failed');
  });
  await closeEndedRun(name, exit);
}

/**
 * Apply the restart policy to one observed exit of a container's main process.
 * @param {{ containerId: string, id?: string, pid?: number, exitStatus?: number, exitedAt?: object }} exit
 */
export async function handleContainerExit({ containerId, id, pid, exitStatus, exitedAt }) {
  if (!containerId) return;
  /* Exec'd processes (console sessions) publish /tasks/exit too; only the
   * main process carries the container id as its process id. */
  if (id && id !== containerId) return;
  const name = containerId;
  const code = Number(exitStatus) || 0;

  const pids = intentionalStopPids.get(name);
  if (pids?.has(Number(pid))) {
    pids.delete(Number(pid));
    if (pids.size === 0) intentionalStopPids.delete(name);
    log()?.info?.({ container: name, exitCode: code }, 'Container stopped by Wisp — restart policy not applied');
    return;
  }

  const exit = { pid: Number(pid), exitCode: code, endedAt: timestampToDate(exitedAt) };
  let config;
  try {
    config = await readContainerConfig(name);
  } catch (err) {
    cancelPendingRestart(name);
    backoffState.delete(name);
    if (isContainerRecordUnreadable(err)) {
      log()?.warn?.({ container: name, exitCode: code, err: err.message, detail: err.raw }, 'Container exited — restart policy not applied: its configuration could not be read');
      await settleUnexpectedExit(name, exit);
    }
    /* else container.json gone — a deleted container's late exit event */
    return;
  }

  await settleUnexpectedExit(name, exit);

  const policy = config.restartPolicy ?? DEFAULT_RESTART_POLICY;
  if (!RESTART_POLICIES.includes(policy)) {
    log()?.warn?.({ container: name, policy }, 'Unknown restartPolicy — not restarting');
    return;
  }
  if (!policyRestarts(policy, code)) {
    backoffState.delete(name);
    log()?.info?.({ container: name, exitCode: code, policy }, 'Container exited — restart policy does not restart it');
    return;
  }
  scheduleRestart(name, code, policy, 'exit');
}

/** Decode a `/tasks/exit` envelope payload (containerd.events.TaskExit) and apply the policy. */
export function handleTaskExitEvent(anyEvent) {
  const type = containerState.protoTypes?.['containerd.events.TaskExit']?.type;
  const buf = anyEvent?.value;
  if (!type || !buf || buf.length === 0) return;
  let ev;
  try {
    ev = type.toObject(type.decode(Buffer.isBuffer(buf) ? buf : Buffer.from(buf)), { defaults: true });
  } catch (err) {
    log()?.warn?.({ err: err?.message || String(err) }, 'Could not decode /tasks/exit event');
    return;
  }
  handleContainerExit(ev).catch((err) => {
    log()?.warn?.({ err: err?.message || String(err), container: ev.containerId }, 'Restart-policy exit handler threw');
  });
}
