/* Waiting for a container's operation lock, as the manager's own work does. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  acquireContainerOperationLock, acquireContainerOperationLockWhenFree, tryAcquireContainerOperationLock,
} from './containerOperationLock.js';

test('who waits for the lock gets it when it is released, in order, and a command that comes meanwhile is refused', async () => {
  const release = acquireContainerOperationLock('c', 'backup');
  const order = [];
  const wait = (label) => acquireContainerOperationLockWhenFree('c', label).then((r) => { order.push(label); return r; });
  const first = wait('first');
  const second = wait('second');
  await new Promise(setImmediate);
  assert.deepEqual(order, []);

  release();
  release(); // a second release frees nobody else's lock
  assert.throws(() => acquireContainerOperationLock('c', 'stop'), (err) => err.code === 'CONTAINER_BUSY' && /first in progress/.test(err.message));
  const releaseFirst = await first;
  assert.deepEqual(order, ['first']);
  releaseFirst();
  (await second)();
  assert.deepEqual(order, ['first', 'second']);

  const free = tryAcquireContainerOperationLock('c', 'start');
  assert.ok(free);
  free();
});
