import { test } from 'node:test';
import assert from 'node:assert/strict';

import { changedFields } from '../../hooks/editorValues.js';
import {
  commandForm, commandProblems, commandSent, createRunnerBody, defaultRunnerDraft, folderForm, folderProblems,
  folderSent, foldersWith, foldersWithout, imageUpdateSent, limitsForm, limitsProblems, limitsSent, runnerDraftProblems,
} from './runnerForms.js';

const RUNNER = {
  name: 'bench', image: 'busybox:latest', command: null, cpuLimit: null, memoryLimitMiB: 256,
  stopGraceSeconds: 10, keepRuns: 20,
  folders: [{ name: 'spec', containerPath: '/spec', keep: false }, { name: 'out', containerPath: '/out', keep: true }],
};

test('the New runner draft needs a name and an image, and the create sends them trimmed', () => {
  const draft = defaultRunnerDraft();
  assert.deepEqual(Object.keys(runnerDraftProblems(draft)).sort(), ['image', 'name']);
  const filled = { name: ' bench ', image: ' busybox:latest ' };
  assert.deepEqual(runnerDraftProblems(filled), {});
  assert.deepEqual(createRunnerBody(filled), { name: 'bench', image: 'busybox:latest' });
});

test('an image update pulls the runner\'s own image again, or moves to the one typed', () => {
  assert.equal(imageUpdateSent({ image: 'busybox:latest' }, 'busybox:latest'), null);
  assert.equal(imageUpdateSent({ image: ' alpine:3 ' }, 'busybox:latest'), 'alpine:3');
});

test('a folder needs a name with no "/" and an absolute path; the PATCH sends the whole list', () => {
  assert.deepEqual(folderForm(null), { name: '', containerPath: '', keep: false });
  assert.deepEqual(Object.keys(folderProblems(folderForm(null))).sort(), ['containerPath', 'name']);
  assert.ok(folderProblems({ name: 'a/b', containerPath: '/x', keep: false }).name);
  assert.ok(folderProblems({ name: 'a', containerPath: 'x', keep: false }).containerPath);
  assert.deepEqual(folderProblems({ name: 'a', containerPath: '/x', keep: false }), {});

  const added = folderSent({ name: ' logs ', containerPath: ' /logs ', keep: true });
  assert.deepEqual(foldersWith(RUNNER.folders, null, added), [...RUNNER.folders, { name: 'logs', containerPath: '/logs', keep: true }]);
  assert.deepEqual(foldersWith(RUNNER.folders, 'spec', added), [added, RUNNER.folders[1]]);
  assert.deepEqual(foldersWithout(RUNNER.folders, 'spec'), [RUNNER.folders[1]]);
  // By name, not position: an edit of "out" lands on it after "spec" went from the list.
  assert.deepEqual(foldersWith([RUNNER.folders[1]], 'out', added), [added]);
  assert.deepEqual(foldersWithout([RUNNER.folders[1]], 'spec'), [RUNNER.folders[1]]);
  // A folder with one name as another is the server's to refuse: the list goes as typed.
  assert.deepEqual(foldersWith(RUNNER.folders, null, { ...added, name: 'spec' }).map((f) => f.name), ['spec', 'out', 'spec']);
});

test('the limits send only what changed, a cleared CPU or memory limit as null', () => {
  const start = limitsForm(RUNNER);
  assert.deepEqual(start, { cpuLimit: '', memoryLimitMiB: '256', stopGraceSeconds: '10', keepRuns: '20' });
  const form = { ...start, cpuLimit: '1.5', memoryLimitMiB: '', keepRuns: '5' };
  assert.deepEqual(limitsProblems(form), {});
  assert.deepEqual(changedFields(limitsSent(form), limitsSent(start)), { cpuLimit: 1.5, memoryLimitMiB: null, keepRuns: 5 });
  const bad = { cpuLimit: '0', memoryLimitMiB: '1.5', stopGraceSeconds: '0', keepRuns: 'x' };
  assert.deepEqual(Object.keys(limitsProblems(bad)).sort(), ['cpuLimit', 'keepRuns', 'memoryLimitMiB', 'stopGraceSeconds']);
});

test('the command is one line of shell quoting; empty sends null, the image\'s own', () => {
  assert.deepEqual(commandForm({ command: ['sh', '-c', 'echo hi'] }), { command: "sh -c 'echo hi'" });
  assert.deepEqual(commandSent({ command: "sh -c 'echo hi'" }), { command: ['sh', '-c', 'echo hi'] });
  assert.deepEqual(commandSent({ command: '  ' }), { command: null });
  assert.ok(commandProblems({ command: "sh -c 'open" }).command);
});
