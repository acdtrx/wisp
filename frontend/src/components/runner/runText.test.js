import { test } from 'node:test';
import assert from 'node:assert/strict';

import { lastEndedRun, runIsOn, runLength, runsOnText, runStateText, runStateTone } from './runText.js';

const run = (fields) => ({ state: 'ended', outcome: null, exitCode: null, stopRequestedAt: null, ...fields });

test('a run that is on reads as Starting, Running or Stopping', () => {
  assert.equal(runStateText(run({ state: 'starting' })), 'Starting');
  assert.equal(runStateText(run({ state: 'running' })), 'Running');
  assert.equal(runStateText(run({ state: 'running', stopRequestedAt: '2026-12-21T10:00:00.000Z' })), 'Stopping');
  assert.ok(runIsOn(run({ state: 'starting' })) && runIsOn(run({ state: 'running' })) && !runIsOn(run({})));
});

test('an ended run reads as its outcome, an exit with its code, red when not 0 and when its start failed', () => {
  const cases = [
    [{ outcome: 'exited', exitCode: 0 }, 'Exited 0', 'ended'],
    [{ outcome: 'exited', exitCode: 1 }, 'Exited 1', 'failed'],
    [{ outcome: 'stopped', exitCode: 143 }, 'Stopped', 'ended'],
    [{ outcome: 'killed', exitCode: 137 }, 'Killed', 'ended'],
    [{ outcome: 'failed' }, 'Failed to start', 'failed'],
    [{ outcome: 'interrupted' }, 'Interrupted', 'ended'],
  ];
  for (const [fields, text, tone] of cases) {
    assert.equal(runStateText(run(fields)), text);
    assert.equal(runStateTone(run(fields)), tone, text);
  }
  assert.equal(runStateTone(run({ state: 'running' })), 'running');
});

test('the run that ended last is the one with the latest end, not the latest start', () => {
  const runs = [
    { name: 'newest', state: 'running', startedAt: '2026-12-21T10:05:00Z', endedAt: null },
    { name: 'short', state: 'ended', startedAt: '2026-12-21T10:03:00Z', endedAt: '2026-12-21T10:03:10Z' },
    { name: 'long', state: 'ended', startedAt: '2026-12-21T10:00:00Z', endedAt: '2026-12-21T10:04:00Z' },
    { name: 'early', state: 'ended', startedAt: '2026-12-21T09:00:00Z', endedAt: '2026-12-21T09:01:00Z' },
  ];
  assert.equal(lastEndedRun(runs).name, 'long');
  assert.equal(lastEndedRun([runs[0]]), null);
  assert.equal(lastEndedRun([]), null);
});

test('the header counts the runs that are on', () => {
  assert.equal(runsOnText(0), 'No run on');
  assert.equal(runsOnText(undefined), 'No run on');
  assert.equal(runsOnText(1), '1 run on');
  assert.equal(runsOnText(3), '3 runs on');
});

test('a run lasts from its start to its end, or to now while it is on', () => {
  const startedAt = '2026-12-21T10:00:00.000Z';
  assert.equal(runLength({ startedAt, endedAt: '2026-12-21T10:00:12.400Z' }), '12 s');
  assert.equal(runLength({ startedAt, endedAt: '2026-12-21T10:03:02.000Z' }), '3 min 2 s');
  assert.equal(runLength({ startedAt, endedAt: '2026-12-21T11:04:30.000Z' }), '1 h 4 min');
  assert.equal(runLength({ startedAt, endedAt: null }, Date.parse('2026-12-21T10:00:05.000Z')), '5 s');
  assert.equal(runLength({ startedAt: null }), null);
});
