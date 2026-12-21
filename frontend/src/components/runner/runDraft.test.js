import { test } from 'node:test';
import assert from 'node:assert/strict';

import { defaultRunDraft, emptyEnvRow, inputFoldersText, LABEL_MAX, runDraftProblems, runStart } from './runDraft.js';

const row = (key, value) => ({ ...emptyEnvRow(), key, value });

test('an empty draft starts a run with nothing: the JSON start with no label and no env', () => {
  assert.deepEqual(runDraftProblems(defaultRunDraft()), {});
  assert.deepEqual(runStart(defaultRunDraft()), {});
  assert.deepEqual(runStart({ label: '  ', input: null, env: [row('', '')] }), {});
});

test('a start sends the label trimmed, the variables by name, and the input', () => {
  const input = { name: 'spec.tar.gz' };
  assert.deepEqual(runStart({ label: ' build 12 ', input, env: [row(' MODE ', 'fast'), row('EMPTY', '')] }), {
    label: 'build 12', env: { MODE: 'fast', EMPTY: '' }, input,
  });
});

test('a long label, a value without a name and two variables of one name are problems', () => {
  assert.ok(runDraftProblems({ label: 'x'.repeat(LABEL_MAX + 1), input: null, env: [] }).label);
  assert.equal(runDraftProblems({ label: 'x'.repeat(LABEL_MAX), input: null, env: [] }).label, undefined);
  assert.ok(runDraftProblems({ label: '', input: null, env: [row('', 'v')] }).env);
  assert.match(runDraftProblems({ label: '', input: null, env: [row('A', '1'), row('A ', '2')] }).env, /Two variables are named A/);
});

test('the input says which of the runner\'s folders it may fill', () => {
  assert.match(inputFoldersText([{ name: 'spec' }]), /the folder spec/);
  assert.match(inputFoldersText([{ name: 'spec' }, { name: 'data' }, { name: 'out' }]), /spec, data or out/);
});
