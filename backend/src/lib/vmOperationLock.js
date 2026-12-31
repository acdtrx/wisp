/**
 * Per-VM operation lock (docs/specs/BACKUPS.md, Per-VM operation lock), app
 * glue.
 *
 * In memory only: a backend restart ends every operation that held a lock.
 * Acquire is synchronous, so a caller that acquires before its first `await`
 * after the check cannot race another request for the same VM.
 */
import { createAppError } from './appErrors.js';

/**
 * @typedef {'create' | 'restore' | 'start' | 'stop' | 'force stop' | 'reboot' | 'suspend' | 'resume'
 *   | 'backup' | 'delete' | 'rename' | 'config edit' | 'disk change' | 'CD-ROM change' | 'USB change'
 *   | 'cloud-init change'} VmOperation
 */

/** @type {Map<string, VmOperation>} VM name → operation label holding the lock */
const held = new Map();

/**
 * Take the lock for `name`, or throw `VM_BUSY` if another operation holds it.
 * @param {string} name - VM name
 * @param {VmOperation} operation - label for the 409 message
 * @returns {() => void} release — idempotent
 */
export function acquireVmOperationLock(name, operation) {
  const current = held.get(name);
  if (current) {
    throw createAppError(
      'VM_BUSY',
      // The UI shows only the message, so it names the running operation.
      `VM "${name}" is busy (${current} in progress)`,
      `Another operation on this VM (${current}) is in progress — retry when it finishes`,
    );
  }
  held.set(name, operation);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    held.delete(name);
  };
}

/**
 * Run `fn` while holding the lock for `name`; released when `fn` settles.
 * @template T
 * @param {string} name
 * @param {VmOperation} operation
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withVmOperationLock(name, operation, fn) {
  const release = acquireVmOperationLock(name, operation);
  try {
    return await fn();
  } finally {
    release();
  }
}
