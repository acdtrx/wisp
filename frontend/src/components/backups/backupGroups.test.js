import { test } from 'node:test';
import assert from 'node:assert/strict';

import { groupBackups } from './backupGroups.js';

const containerRow = (name, timestamp, workload) => ({
  name, timestamp, workload, destinationId: 'local', destinationLabel: 'Local', sizeBytes: 10, origin: 'manual',
});
const vmRow = ({ name, ...row }) => ({ ...row, vmName: name });
const none = { vms: [], containers: [], vmBackups: [], containerBackups: [], status: null };

/** Each card as `name (live | deleted)` and its backups' `folder/timestamp`. */
const cards = (groups) => groups.map((g) => [
  `${g.name} (${g.live ? 'live' : 'deleted'})`, g.backups.map((b) => `${b.name}/${b.timestamp}`),
]);

test('a renamed workload\'s card holds its earlier names\' backups beside the new ones, newest first', () => {
  const rows = [containerRow('site', 't2', 'site'), containerRow('web', 't1', 'site'), containerRow('web', 't3', 'site')];
  const expected = [['site (live)', ['web/t3', 'site/t2', 'web/t1']]];
  const ofContainers = groupBackups({ ...none, containers: [{ name: 'site', state: 'stopped' }], containerBackups: rows });
  assert.deepEqual(cards(ofContainers), expected);
  assert.equal(ofContainers[0].totalBytes, 30);
  assert.deepEqual(cards(groupBackups({ ...none, vms: [{ name: 'site', state: 'shutoff' }], vmBackups: rows.map(vmRow) })), expected);
});

test('backups of no live workload have a deleted one\'s card, beside a live one of the same name', () => {
  const attempt = { ok: false };
  const groups = groupBackups({
    ...none,
    containers: [{ name: 'web', state: 'running', autoBackup: true }],
    containerBackups: [containerRow('web', 't1', null), containerRow('web', 't2', 'web')],
    status: { containers: { web: attempt } },
  });
  assert.deepEqual(cards(groups), [['web (live)', ['web/t2']], ['web (deleted)', ['web/t1']]]);
  assert.notEqual(groups[0].key, groups[1].key);
  assert.deepEqual(groups.map((g) => [g.status, g.autoBackup]), [[attempt, true], [null, false]]);
});

test('a VM and a container of one name have a card each', () => {
  const groups = groupBackups({
    ...none,
    vms: [{ name: 'web', state: 'shutoff' }],
    vmBackups: [vmRow(containerRow('web', 't1', 'web'))],
    containerBackups: [containerRow('web', 't2', null)],
  });
  assert.deepEqual(groups.map((g) => [g.kind, g.live, g.backups.length]), [['vm', true, 1], ['container', false, 1]]);
});

test('a broken container\'s card is a live one\'s, and holds the backups of the folder with its name, which the server says are nobody\'s', () => {
  const groups = groupBackups({
    ...none,
    containers: [{ name: 'web', state: 'broken', error: 'not valid JSON' }, { name: 'api', state: 'stopped' }],
    vmBackups: [vmRow(containerRow('web', 't4', null))],
    containerBackups: [containerRow('web', 't1', null), containerRow('api', 't2', null), containerRow('web', 't3', 'api')],
  });
  assert.deepEqual(groups.map((g) => [g.kind, g.name, g.live, g.state, g.backups.map((b) => b.timestamp)]), [
    ['container', 'api', true, 'stopped', ['t3']],
    ['container', 'web', true, 'broken', ['t1']],
    ['container', 'api', false, 'unknown', ['t2']],
    ['vm', 'web', false, 'unknown', ['t4']],
  ]);
});
