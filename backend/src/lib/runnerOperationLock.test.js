import { test } from 'node:test';
import assert from 'node:assert/strict';

import { acquireRunnerJobLock, acquireRunnerSharedHold } from './runnerOperationLock.js';

test('while a job holds a runner, a command is refused RUNNER_BUSY naming it; starts share the runner', () => {
  const releaseJob = acquireRunnerJobLock('r', 'delete');
  assert.throws(() => acquireRunnerSharedHold('r'), (err) => err.code === 'RUNNER_BUSY' && /delete in progress/.test(err.message));
  assert.throws(() => acquireRunnerJobLock('r', 'image update'), { code: 'RUNNER_BUSY' });
  // Another runner is not held.
  acquireRunnerSharedHold('other')();
  releaseJob();
  releaseJob(); // idempotent

  const a = acquireRunnerSharedHold('r');
  const b = acquireRunnerSharedHold('r');
  assert.throws(() => acquireRunnerJobLock('r', 'delete'), { code: 'RUNNER_BUSY' });
  a();
  assert.throws(() => acquireRunnerJobLock('r', 'delete'), { code: 'RUNNER_BUSY' });
  b();
  acquireRunnerJobLock('r', 'delete')();
});
