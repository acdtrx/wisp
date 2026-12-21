import { test } from 'node:test';
import assert from 'node:assert/strict';

import { acquireRunnerJobLock, acquireRunnerSharedHold, runnerCommandsSettled } from './runnerOperationLock.js';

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
  a();
  b();
  acquireRunnerJobLock('r', 'delete')();
});

test('a job is never refused for a command in progress: it takes the runner, and waits for the commands to settle', async () => {
  const command = acquireRunnerSharedHold('w');
  const releaseJob = acquireRunnerJobLock('w', 'delete');
  assert.throws(() => acquireRunnerSharedHold('w'), { code: 'RUNNER_BUSY' }, 'no command takes the runner after the job did');
  let settled = false;
  const waited = runnerCommandsSettled('w').then(() => { settled = true; });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(settled, false);
  command();
  await waited;
  assert.equal(settled, true);
  releaseJob();
  await runnerCommandsSettled('nothing-holds-this'); // resolves at once
});
