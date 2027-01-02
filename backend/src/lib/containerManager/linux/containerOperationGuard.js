/**
 * containerManager-internal slots for the embedder's per-container operation lock,
 * which the manager's own background work takes too (docs/specs/CONTAINERS-LIFECYCLE.md,
 * Per-container operation lock). The lock is the embedder's (Wisp:
 * lib/containerOperationLock.js), given via
 * `containerManager.configure({ tryAcquireOperationLock, acquireOperationLockWhenFree })`:
 * a sync `(name, operation) => release | null` — null when the container is busy,
 * otherwise an idempotent release function — and one that waits its turn,
 * `(name, operation) => Promise<release>`.
 */
let tryAcquireFn = null;
let acquireWhenFreeFn = null;

export function setOperationLock({ tryAcquireOperationLock: tryAcquire, acquireOperationLockWhenFree: acquireWhenFree }) {
  if (typeof tryAcquire !== 'function' || typeof acquireWhenFree !== 'function') {
    throw new Error('containerManager.configure: tryAcquireOperationLock and acquireOperationLockWhenFree must be functions (name, operation)');
  }
  tryAcquireFn = tryAcquire;
  acquireWhenFreeFn = acquireWhenFree;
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

/**
 * Take the embedder's lock for `name` as soon as the operation that holds it ends.
 * @param {string} name
 * @param {string} operation - label the embedder reports to a refused caller
 * @returns {Promise<() => void>}
 */
export function acquireOperationLockWhenFree(name, operation) {
  if (acquireWhenFreeFn === null) {
    throw new Error('containerManager not configured — call containerManager.configure() during boot');
  }
  return acquireWhenFreeFn(name, operation);
}
