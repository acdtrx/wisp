/**
 * Per-container operation lock (docs/specs/CONTAINERS-LIFECYCLE.md,
 * Per-container operation lock), app glue. containerManager cannot import it:
 * its own starts and writes take it through `tryAcquireContainerOperationLock`,
 * handed to `containerManager.configure` (lib/managerBootstrap.js).
 *
 * In memory only: a backend restart ends every operation that held a lock.
 * Acquire is synchronous, so a caller that acquires before its first `await`
 * after the check cannot race another request for the same container.
 */
import { createAppError } from './appErrors.js';

/** @type {Map<string, string>} container name → operation label holding the lock */
const held = new Map();

/**
 * Take the lock for `name`, or return null when another operation holds it.
 * @param {string} name - container name
 * @param {string} operation - label naming the operation in a 409 (e.g. 'start', 'backup')
 * @returns {(() => void) | null} release — idempotent; null when busy
 */
export function tryAcquireContainerOperationLock(name, operation) {
  if (held.has(name)) return null;
  held.set(name, operation);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    held.delete(name);
  };
}

/**
 * Take the lock for `name`, or throw `CONTAINER_BUSY` naming the operation
 * that holds it.
 * @param {string} name - container name
 * @param {string} operation - label naming the operation in a 409
 * @returns {() => void} release — idempotent
 */
export function acquireContainerOperationLock(name, operation) {
  const release = tryAcquireContainerOperationLock(name, operation);
  if (release) return release;
  const current = held.get(name);
  throw createAppError(
    'CONTAINER_BUSY',
    `Container "${name}" is busy (${current} in progress)`,
    `Another operation (${current}) is running on this container — retry when it finishes`,
  );
}

/**
 * Run `fn` while holding the lock for `name`; released when `fn` settles.
 * @template T
 * @param {string} name
 * @param {string} operation
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withContainerOperationLock(name, operation, fn) {
  const release = acquireContainerOperationLock(name, operation);
  try {
    return await fn();
  } finally {
    release();
  }
}
