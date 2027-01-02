/**
 * What containerd's answer about a task says (getTaskState's): its status, whether it is
 * on, its process, when that ended.
 */

/** containerd.types.task.Status names */
const TASK_STATUS_NAMES = ['UNKNOWN', 'CREATED', 'RUNNING', 'STOPPED', 'PAUSED', 'PAUSING'];

const CANON_TO_UI = {
  UNKNOWN: 'unknown',
  CREATED: 'created',
  RUNNING: 'running',
  STOPPED: 'stopped',
  PAUSED: 'paused',
  PAUSING: 'pausing',
};

/**
 * A task status as Wisp compares it: the enum's name, which gRPC answers carry
 * (the proto loader decodes enums as strings); anything else, or none, is UNKNOWN.
 */
export function normalizeTaskStatus(status) {
  return TASK_STATUS_NAMES.includes(status) ? status : 'UNKNOWN';
}

/** Whether a task (getTaskState's answer) is on: running or paused. */
export function isTaskOn(task) {
  return !!task && (task.status === 'RUNNING' || task.status === 'PAUSED');
}

/**
 * The pid of a task's main process, null when none runs. A task that exited stays in
 * containerd, with the pid its process had, until it is deleted; that number may be
 * another process's by then. A paused process is still there, and keeps its pid.
 */
export function taskPid(task) {
  const alive = isTaskOn(task) || task?.status === 'PAUSING';
  return alive ? Number(task.pid) || null : null;
}

/**
 * UI / API state string for a container task (list row, detail, stats SSE).
 */
export function containerTaskStatusToUi(task) {
  if (!task) return 'stopped';
  const canon = normalizeTaskStatus(task.status);
  return CANON_TO_UI[canon] || 'unknown';
}

/** A protobuf Timestamp as a Date, null when it is unset. */
export function timestampToDate(ts) {
  if (!ts) return null;
  const ms = Number(ts.seconds ?? 0) * 1000 + Math.floor(Number(ts.nanos ?? 0) / 1e6);
  return ms > 0 ? new Date(ms) : null;
}
