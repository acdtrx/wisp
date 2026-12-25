/*
 * The images with what uses them, with the container manager and the runners mocked
 * (node --test --experimental-test-module-mocks). Which containers and which runners
 * use an image is each side's rule (containerManagerList.test.js, runnerViews.test.js).
 */
import { beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';

import { createEmitter } from './base/index.js';

const imagesChange = createEmitter('images', () => null);
const listChange = createEmitter('list', () => null);
const runnerImageChange = createEmitter('runner images', () => null);
/** Each side's users by image name; `unreadable` fails the read. */
const containers = { byImage: {}, unreadable: false };
const runners = { byImage: {}, unreadable: false };
const readUsers = (side) => async () => {
  if (side.unreadable) throw Object.assign(new Error('not valid JSON'), { code: 'PARSE_ERROR' });
  return (imageName) => side.byImage[imageName] ?? [];
};
const mockModule = (path, exports) => mock.module(new URL(path, import.meta.url).href, { exports });
mockModule('./containerManager/index.js', {
  listContainerImages: async () => ['localhost/app:1', 'localhost/app:2', 'localhost/app:3'].map((name) => ({ name, digest: 'sha256:00' })),
  readContainerImageUsers: readUsers(containers),
  subscribeImagesChange: imagesChange.subscribe,
  subscribeContainerListChange: listChange.subscribe,
});
mockModule('./runners/index.js', { readRunnerImageUsers: readUsers(runners), subscribeRunnerImageChange: runnerImageChange.subscribe });

const { listImagesWithUsers, subscribeImageListChange } = await import('./containerImages.js');

const usedByName = async () => Object.fromEntries((await listImagesWithUsers()).map((i) => [i.name, i.usedBy]));

beforeEach(() => {
  for (const side of [containers, runners]) Object.assign(side, { byImage: {}, unreadable: false });
});

test('each image names the containers and the runners that use it', async () => {
  containers.byImage = { 'localhost/app:2': ['web', 'worker'], 'localhost/app:3': ['web2'] };
  runners.byImage = { 'localhost/app:3': ['nightly'] };
  assert.deepEqual(await usedByName(), {
    'localhost/app:1': [],
    'localhost/app:2': [{ kind: 'container', name: 'web' }, { kind: 'container', name: 'worker' }],
    'localhost/app:3': [{ kind: 'container', name: 'web2' }, { kind: 'runner', name: 'nightly' }],
  });
});

test('when the containers or the runners cannot be read, no image says what uses it', async () => {
  const unknown = { 'localhost/app:1': null, 'localhost/app:2': null, 'localhost/app:3': null };
  containers.unreadable = true;
  assert.deepEqual(await usedByName(), unknown);
  containers.unreadable = false;
  runners.unreadable = true;
  assert.deepEqual(await usedByName(), unknown);
});

test('the list is announced on a change of the images and of what uses them, not of a state', () => {
  let told = 0;
  const unsubscribe = subscribeImageListChange(() => { told += 1; });
  /** How often `change` was announced. */
  const announced = (change) => { const before = told; change(); return told - before; };
  /* The list as it was when the page subscribed; the manager tells each change with the list before it. */
  let last = [{ name: 'web', image: 'localhost/app:1', state: 'running' }];
  const emitList = (next) => () => { const previous = last; last = next; listChange.emit(next, previous); };
  const list = (...entries) => emitList(entries.map(([name, image, state = 'running']) => ({ name, image, state })));

  assert.equal(announced(list(['web', 'localhost/app:1', 'stopped'])), 0, 'a container stopped, the first change since subscribing');
  assert.equal(announced(() => imagesChange.emit()), 1, 'an image');
  assert.equal(announced(list(['web', 'localhost/app:1'], ['api', 'localhost/app:1'])), 1, 'a container created');
  assert.equal(announced(list(['web', 'localhost/app:2'], ['api', 'localhost/app:1'])), 1, 'a container given another image');
  assert.equal(announced(list()), 1, 'a container deleted');
  assert.equal(announced(emitList(null)), 1, 'the containers unreadable');
  assert.equal(announced(list()), 1, 'and read again');
  assert.equal(announced(() => runnerImageChange.emit()), 1, 'a runner created, deleted or given another image');
  unsubscribe();
  assert.equal(announced(() => { imagesChange.emit(); runnerImageChange.emit(); listChange.emit(null, []); }), 0);
});
