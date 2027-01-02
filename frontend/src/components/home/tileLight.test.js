import { test } from 'node:test';
import assert from 'node:assert/strict';

import { countTiles, tileLight } from './tileLight.js';

const tile = (state, rest) => ({ workload: state && { type: 'container', name: 'c', state }, ...rest });

test('a broken container\'s tile is broken, not asleep; a link with no workload is elsewhere', () => {
  assert.deepEqual(['running', 'blocked', 'stopped', 'paused', 'broken', null].map((s) => tileLight(tile(s))),
    ['lit', 'lit', 'asleep', 'asleep', 'broken', 'elsewhere']);
});

test('each tile shown is counted once, and a hidden one not', () => {
  assert.deepEqual(countTiles([tile('running'), tile('broken'), tile('stopped'), tile(null), tile('broken', { hidden: true })]),
    { lit: 1, broken: 1, asleep: 1, elsewhere: 1 });
});
