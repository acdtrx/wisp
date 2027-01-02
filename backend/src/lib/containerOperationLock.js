/**
 * Per-container operation lock (docs/specs/CONTAINERS-LIFECYCLE.md,
 * Per-container operation lock), app glue. containerManager cannot import it:
 * its own starts and writes take it through `tryAcquireContainerOperationLock`
 * and `acquireContainerOperationLockWhenFree`, handed to `containerManager.configure` (lib/managerBootstrap.js).
 *
 * In memory only: a backend restart ends every operation that held a lock.
 * Acquire is synchronous, so a caller that acquires before its first `await`
 * after the check cannot race another request for the same container.
 */
import { createAppError } from './appErrors.js';

/** @type {Map<string, string>} container name → operation label holding the lock */
const held = new Map();

/** @type {Map<string, Array<() => void>>} container name → who waits for its lock, in order */
const waiting = new Map();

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
    const next = waiting.get(name)?.shift();
    if (waiting.get(name)?.length === 0) waiting.delete(name);
    next?.();
  };
}

/**
 * Take the lock for `name` as soon as it is free: of those who wait, first come
 * first served, and before a command that comes once it was released. For the
 * manager's own short work; a command is refused instead.
 * @param {string} name - container name
 * @param {string} operation - label naming the operation in a 409
 * @returns {Promise<() => void>} release — idempotent
 */
export function acquireContainerOperationLockWhenFree(name, operation) {
  const release = tryAcquireContainerOperationLock(name, operation);
  if (release) return Promise.resolve(release);
  return new Promise((resolve) => {
    const waiters = waiting.get(name) ?? [];
    waiters.push(() => resolve(tryAcquireContainerOperationLock(name, operation)));
    waiting.set(name, waiters);
  });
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
