import { test } from 'node:test';
import assert from 'node:assert/strict';

import { defaultRunDraft, emptyEnvRow, LABEL_MAX, runDraftProblems, runStart, withFolderInput } from './runDraft.js';

const FOLDERS = [{ name: 'spec' }, { name: 'data' }];
const row = (key, value) => ({ ...emptyEnvRow(), key, value });

test('an empty draft starts a run with nothing: the JSON start with no label and no env', () => {
  assert.deepEqual(runDraftProblems(defaultRunDraft()), {});
  assert.deepEqual(runStart(defaultRunDraft(), FOLDERS), {});
  assert.deepEqual(runStart({ label: '  ', input: {}, env: [row('', '')] }, FOLDERS), {});
});

test('a start sends the label trimmed, the variables by name, and each picked archive under its folder, in the runner\'s order', () => {
  const spec = { name: 'one.tar.gz' };
  const data = { name: 'two.tar.gz' };
  let draft = { label: ' build 12 ', input: {}, env: [row(' MODE ', 'fast'), row('EMPTY', '')] };
  draft = withFolderInput(draft, 'data', { archive: data });
  draft = withFolderInput(draft, 'spec', { archive: spec });
  assert.deepEqual(runStart(draft, FOLDERS), {
    label: 'build 12', env: { MODE: 'fast', EMPTY: '' }, parts: [{ name: 'spec', file: spec }, { name: 'data', file: data }],
  });
  draft = withFolderInput(draft, 'spec', { archive: null });
  assert.deepEqual(runStart(draft, FOLDERS).parts, [{ name: 'data', file: data }]);
});

test('a long label, a value without a name and two variables of one name are problems', () => {
  assert.ok(runDraftProblems({ label: 'x'.repeat(LABEL_MAX + 1), input: {}, env: [] }).label);
  assert.equal(runDraftProblems({ label: 'x'.repeat(LABEL_MAX), input: {}, env: [] }).label, undefined);
  assert.ok(runDraftProblems({ label: '', input: {}, env: [row('', 'v')] }).env);
  assert.match(runDraftProblems({ label: '', input: {}, env: [row('A', '1'), row('A ', '2')] }).env, /Two variables are named A/);
});
