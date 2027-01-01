/*
 * Which runners use an image, and when that is announced, with the container manager
 * mocked (node --test --experimental-test-module-mocks) and the records in a temporary
 * root.
 */
import { after, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const MANAGER = [
  'startOneOffTask', 'getOneOffTaskLabels', 'getOneOffTask', 'waitForOneOffTask', 'signalOneOffTask', 'readOneOffTaskUsage',
  'removeOneOffTask', 'listOneOffTasks', 'listStrayOneOffNetns', 'applyEnvPatch', 'validateEnvPatch', 'getImageDigest', 'assertContainerdConnected',
];
mock.module(new URL('../containerManager/index.js', import.meta.url).href, {
  exports: Object.fromEntries(MANAGER.map((name) => [name, () => { throw new Error(`${name} is not this test's`); }])),
});

const { assertNoRunnerUsesImage, readRunnerImageUsers } = await import('./runnerViews.js');
const { announceRunner, subscribeRunnerImageChange } = await import('./runnerEvents.js');
const { setRunnersRoot } = await import('./runnerStore.js');

const root = mkdtempSync(path.join(tmpdir(), 'wisp-runner-views-test-'));
after(() => rmSync(root, { recursive: true, force: true }));
setRunnersRoot(root);

function create(name, record) {
  mkdirSync(path.join(root, name), { recursive: true });
  writeFileSync(path.join(root, name, 'runner.json'), record);
}

beforeEach(() => {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root);
});

test('the runners that use an image are those its delete is refused for', async () => {
  create('build', JSON.stringify({ image: 'localhost/app:3' }));
  create('nightly', JSON.stringify({ image: 'localhost/app:3' }));
  const usersOf = await readRunnerImageUsers();
  assert.deepEqual(usersOf('localhost/app:3'), ['build', 'nightly']);
  assert.deepEqual(usersOf('localhost/app:1'), []);
  await assertNoRunnerUsesImage('localhost/app:1');
  await assert.rejects(assertNoRunnerUsesImage('localhost/app:3'), { code: 'CONTAINER_IMAGE_IN_USE', raw: 'build, nightly' });
});

test('a runner that cannot be read leaves it untold, and refuses the delete', async () => {
  create('broken', '{');
  await assert.rejects(readRunnerImageUsers(), { code: 'INTERNAL_ERROR' });
  await assert.rejects(assertNoRunnerUsesImage('localhost/app:1'), { code: 'INTERNAL_ERROR' });
});

test("the runners' images are announced on a create, a delete or an image update, not on a run's state", () => {
  let told = 0;
  const unsubscribe = subscribeRunnerImageChange(() => { told += 1; });
  announceRunner('build');
  announceRunner('build', { list: false });
  assert.equal(told, 0);
  announceRunner('build', { image: true });
  assert.equal(told, 1);
  unsubscribe();
});
