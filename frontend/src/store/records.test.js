import { test } from 'node:test';
import assert from 'node:assert/strict';

import { installBrowser } from '../testing/fakeBrowser.js';
import { CHANGE_KIND } from '../../../shared/wireNames.js';

installBrowser();
const { RECORD, RECORD_KINDS } = await import('./records.js');

test('every kind named by a workload can be gone, by its subject\'s own not-found only', () => {
  const gone = Object.fromEntries(Object.entries(RECORD_KINDS).filter(([, k]) => k.goneCodes).map(([name, k]) => [name, k.goneCodes]));
  assert.deepEqual(gone, {
    [RECORD.VM]: ['VM_NOT_FOUND'],
    [RECORD.VM_USB]: ['VM_NOT_FOUND'],
    [RECORD.VM_CLOUD_INIT]: ['VM_NOT_FOUND'],
    [RECORD.VM_XML]: ['VM_NOT_FOUND'],
    [RECORD.CONTAINER]: ['CONTAINER_NOT_FOUND'],
    [RECORD.CONTAINER_MOUNT_USAGE]: ['CONTAINER_NOT_FOUND'],
    [RECORD.CONTAINER_RUNS]: ['CONTAINER_NOT_FOUND'],
    [RECORD.MOUNT_FILE_CONTENT]: ['CONTAINER_MOUNT_NOT_FOUND', 'CONTAINER_NOT_FOUND'],
    [RECORD.RUNNER]: ['RUNNER_NOT_FOUND'],
    [RECORD.RUN]: ['RUNNER_RUN_NOT_FOUND', 'RUNNER_NOT_FOUND'],
  });
  for (const [name, kind] of Object.entries(RECORD_KINDS)) {
    if (kind.goneCodes) assert.ok(!kind.singleton, `${name}: a singleton is never gone`);
  }
});

test('a container\'s runs are read again when its change is announced, as the end of a run is, and when its state changes', () => {
  const [change, list] = RECORD_KINDS[RECORD.CONTAINER_RUNS].cues;
  assert.deepEqual(change, { change: CHANGE_KIND.CONTAINER, byId: true });
  const state = (value) => list.key([{ name: 'c', state: value }], 'c');
  assert.notEqual(state('running'), state('stopped'));
});

test('a container\'s or a runner\'s record is read again when the list says it broke or was repaired, which nothing else announces', () => {
  const keyOf = (kind) => (row) => RECORD_KINDS[kind].cues[1].key([{ name: 'w', ...row }], 'w');
  const container = keyOf(RECORD.CONTAINER);
  assert.notEqual(container({ state: 'running' }), container({ state: 'broken' }));
  assert.equal(container({ state: 'running' }), container({ state: 'stopped' }));
  const runner = keyOf(RECORD.RUNNER);
  assert.notEqual(runner({ runsOn: 0 }), runner({ state: 'broken' }));
  assert.equal(runner({ runsOn: 0 }), runner({ runsOn: 2 }));
});
