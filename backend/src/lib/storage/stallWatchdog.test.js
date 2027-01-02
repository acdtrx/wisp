/*
 * When a stall watchdog fires and how often it reads its probe, on a mocked clock.
 */
import { beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';

import { createStallWatchdog } from './stallWatchdog.js';

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
});

/** Advance the clock to `seconds`, second by second, `at[second]` run as each comes. */
async function runTo(seconds, at = {}) {
  await new Promise(setImmediate);
  while (Date.now() < seconds * 1000) {
    mock.timers.tick(1000);
    at[Date.now() / 1000]?.();
    await new Promise(setImmediate);
  }
}

/** A 60 s watchdog, and the second it fired at. */
function watch(options = {}) {
  const result = { firedAt: null };
  result.watchdog = createStallWatchdog({ stallMs: 60_000, onStall: () => { result.firedAt = Date.now() / 1000; }, ...options });
  return result;
}

for (const pokedAt of [0, 7, 29, 59]) {
  test(`it fires when its limit has passed since the last poke, at ${pokedAt} s`, async () => {
    const run = watch();
    await runTo(200, { [pokedAt]: () => run.watchdog.poke() });
    assert.equal(run.firedAt, pokedAt + 60);
    assert.equal(run.watchdog.fired, true);
  });
}

test('what a probe reads first is no progress: work that never moves is stopped at the limit', async () => {
  const run = watch({ probe: async () => 42 });
  await runTo(200);
  assert.equal(run.firedAt, 60);
});

test('a probe that changes keeps the work alive, read no more often than every 15 s', async () => {
  const reads = [];
  let value = 0;
  const run = watch({ probe: async () => { reads.push(Date.now() / 1000); return value; } });
  await runTo(400, { 37: () => run.watchdog.poke(), 80: () => { value = 1; }, 130: () => run.watchdog.poke() });
  assert.equal(run.firedAt, 190, 'the limit after the last progress seen');
  const gaps = reads.slice(1).map((at, i) => at - reads[i]);
  assert.ok(Math.min(...gaps) >= 15, `read at ${reads.join(', ')}`);
});

test('a stopped watchdog never fires', async () => {
  const run = watch();
  await runTo(30);
  run.watchdog.stop();
  await runTo(200);
  assert.equal(run.firedAt, null);
});
