/**
 * containerManager-internal slot for the embedder's per-container operation lock,
 * which the manager's own background work takes too (docs/specs/CONTAINERS-LIFECYCLE.md,
 * Per-container operation lock). The lock is the embedder's (Wisp:
 * lib/containerOperationLock.js), given via
 * `containerManager.configure({ tryAcquireOperationLock })`: a sync
 * `(name, operation) => release | null` — null when the container is busy,
 * otherwise an idempotent release function.
 */
let tryAcquireFn = null;

export function setOperationLockAcquirer(fn) {
  if (typeof fn !== 'function') {
    throw new Error('containerManager.configure: tryAcquireOperationLock must be a function (name, operation) => release | null');
  }
  tryAcquireFn = fn;
}

/**
 * Take the embedder's lock for `name`, or return null when another operation
 * holds it.
 * @param {string} name
 * @param {string} operation - label the embedder reports to a refused caller
 * @returns {(() => void) | null}
 */
export function tryAcquireOperationLock(name, operation) {
  if (tryAcquireFn === null) {
    throw new Error('containerManager not configured — call containerManager.configure() during boot');
  }
  return tryAcquireFn(name, operation);
}
