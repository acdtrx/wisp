/*
 * When the start's container steps run, against a fake containerd connection
 * and fake steps (node --test --experimental-test-module-mocks). What each step
 * does, and leaves alone when it runs late, is in the tests of its own module.
 */
import { beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';

import { createEmitter } from './base/index.js';

const connect = createEmitter('connect', () => null);
let connected = false;
/** The steps begun, in order. */
const ran = [];
/** What a step does while it runs, by its name. */
let during = {};

const step = (name) => async (opts) => {
  ran.push(name);
  await during[name]?.(opts);
};

mock.module(new URL('./containerManager/index.js', import.meta.url).href, {
  exports: {
    isContainerdConnected: () => connected,
    subscribeContainerdConnect: connect.subscribe,
    removeImageImportNamesAtBackendBoot: step('image names'),
    closeEndedRunsAtBackendBoot: step('ended runs'),
    resumeStalePausedContainersAtBackendBoot: step('resume'),
    startAutostartContainersAtBackendBoot: step('autostart'),
  },
});
mock.module(new URL('./runners/index.js', import.meta.url).href, { exports: { sweepRunsAtBoot: step('runs') } });

const { runContainerBootSteps } = await import('./containerBootSteps.js');

const ALL = ['image names', 'ended runs', 'resume', 'autostart', 'runs'];
const log = { info() {}, warn() {}, error() {} };
const settled = () => new Promise((resolve) => { setImmediate(resolve); });

function containerdAnswers() {
  connected = true;
  connect.emit();
}

beforeEach(() => {
  connected = false;
  ran.length = 0;
  during = {};
});

test('with containerd answering at the start, the steps are done in order before the start goes on, and no connect runs them again', async () => {
  connected = true;
  await runContainerBootSteps({ log, signal: new AbortController().signal });
  assert.deepEqual(ran, ALL);
  containerdAnswers();
  await settled();
  assert.deepEqual(ran, ALL);
});

test('with containerd down at the start, the start goes on; the steps run once, at the first connect', async () => {
  await runContainerBootSteps({ log, signal: new AbortController().signal });
  assert.deepEqual(ran, []);
  containerdAnswers();
  await settled();
  assert.deepEqual(ran, ALL);
  containerdAnswers();
  await settled();
  assert.deepEqual(ran, ALL);
});

test('a second connect while the late steps run does not begin them again', async () => {
  const gate = Promise.withResolvers();
  during.resume = () => gate.promise;
  await runContainerBootSteps({ log, signal: new AbortController().signal });
  containerdAnswers();
  await settled();
  containerdAnswers();
  await settled();
  assert.deepEqual(ran, ['image names', 'ended runs', 'resume']);
  gate.resolve();
  await settled();
  assert.deepEqual(ran, ALL);
});

test('Wisp stopping ends the late steps after the one that runs, and a connect after it runs none', async () => {
  const stopping = new AbortController();
  during.resume = () => stopping.abort();
  await runContainerBootSteps({ log, signal: stopping.signal });
  containerdAnswers();
  await settled();
  assert.deepEqual(ran, ['image names', 'ended runs', 'resume']);

  ran.length = 0;
  connected = false;
  const stopped = new AbortController();
  await runContainerBootSteps({ log, signal: stopped.signal });
  stopped.abort();
  containerdAnswers();
  await settled();
  assert.deepEqual(ran, []);
});
