import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isRunName, isRunnerName, pickRunName } from './runnerNames.js';
import { ADJECTIVES, NOUNS } from './runNameWords.js';

test('a runner name follows a container\'s rules and is at most 40 characters', () => {
  assert.ok(isRunnerName('bench-build'));
  assert.ok(isRunnerName('a.b_c-1'));
  assert.ok(isRunnerName('x'.repeat(40)));
  assert.equal(isRunnerName('x'.repeat(41)), false);
  assert.equal(isRunnerName('.hidden'), false);
  assert.equal(isRunnerName('a..b'), false);
  assert.equal(isRunnerName('with space'), false);
  assert.equal(isRunnerName(''), false);
});

test('a run name is two lowercase words joined by a hyphen', () => {
  assert.ok(isRunName('brave-otter'));
  assert.equal(isRunName('Brave-otter'), false);
  assert.equal(isRunName('brave'), false);
  assert.equal(isRunName('brave-otter-two'), false);
  assert.equal(isRunName('brave_otter'), false);
});

test('the word lists hold distinct lowercase words that keep a run on the LAN within a DNS label', () => {
  for (const list of [ADJECTIVES, NOUNS]) {
    assert.equal(new Set(list).size, list.length);
    for (const word of list) assert.match(word, /^[a-z]{1,10}$/);
  }
  const longest = Math.max(...ADJECTIVES.map((w) => w.length)) + 1 + Math.max(...NOUNS.map((w) => w.length));
  assert.ok(40 + 1 + longest <= 63, `<runner>-<run> is at most ${40 + 1 + longest}`);
  for (const a of ADJECTIVES) for (const n of NOUNS) assert.ok(isRunName(`${a}-${n}`));
});

test('a run is named with a free name: a taken one is picked again', () => {
  const picks = [0, 0, 0, 1];
  const pick = () => picks.shift() ?? 0;
  const taken = new Set([`${ADJECTIVES[0]}-${NOUNS[0]}`]);
  assert.equal(pickRunName(taken, pick), `${ADJECTIVES[0]}-${NOUNS[1]}`);
});

test('with all but one name taken, the free one is found', () => {
  const taken = new Set();
  for (const a of ADJECTIVES) for (const n of NOUNS) taken.add(`${a}-${n}`);
  const last = `${ADJECTIVES.at(-1)}-${NOUNS.at(-1)}`;
  taken.delete(last);
  assert.equal(pickRunName(taken), last);
  taken.add(last);
  assert.throws(() => pickRunName(taken), { code: 'CONFIG_ERROR' });
});
