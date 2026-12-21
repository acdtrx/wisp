import { test } from 'node:test';
import assert from 'node:assert/strict';

import { runsPastRetention } from './runRetention.js';

const run = (name, state, minute) => ({ name, state, startedAt: `2026-12-21T10:${String(minute).padStart(2, '0')}:00.000Z` });

test('the newest keepRuns ended runs are kept; a run that is on neither goes nor counts', () => {
  const runs = [run('a', 'ended', 1), run('b', 'ended', 2), run('c', 'ended', 3), run('d', 'ended', 4), run('e', 'running', 5)];
  assert.deepEqual(runsPastRetention(runs, 2).sort(), ['a', 'b']);
  assert.deepEqual(runsPastRetention([run('x', 'starting', 0), ...runs], 2).sort(), ['a', 'b']);
  assert.deepEqual(runsPastRetention(runs, 20), []);
  // Order is by start, whatever order the list came in.
  assert.deepEqual(runsPastRetention([...runs].reverse(), 3), ['a']);
});
