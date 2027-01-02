/*
 * When the start's container steps run, against a fake containerd connection
 * and fake steps (node --test --experimental-test-module-mocks). What each step
 * does, and leaves alone when it runs late, is in the tests of its own module.
 */
import { beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';

import { createEmitter } from './base/index.js';

const connect = createEmitter('connect', () => null);
/** containerd was away, and its events stream is open again. */
const reconnect = createEmitter('reconnect', () => null);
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
    subscribeContainerdReconnect: reconnect.subscribe,
    removeImageImportNamesAtBackendBoot: step('image names'),
    closeEndedRuns: step('ended runs'),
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

/** Each test's Wisp: stopped before the next one starts. */
let stopping = new AbortController();
beforeEach(() => {
  stopping.abort();
  stopping = new AbortController();
  connected = false;
  ran.length = 0;
  during = {};
});

test('with containerd answering at the start, the steps are done in order before the start goes on, and no connect runs them again', async () => {
  connected = true;
  await runContainerBootSteps({ log, signal: stopping.signal });
  assert.deepEqual(ran, ALL);
  containerdAnswers();
  await settled();
  assert.deepEqual(ran, ALL);
});

test('with containerd down at the start, the start goes on; the steps run once, at the first connect', async () => {
  await runContainerBootSteps({ log, signal: stopping.signal });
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
  await runContainerBootSteps({ log, signal: stopping.signal });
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

test('each time containerd was away the ended runs are closed, and no other step runs again', async () => {
  connected = true;
  await runContainerBootSteps({ log, signal: stopping.signal });
  ran.length = 0;
  for (const times of [1, 2]) {
    reconnect.emit();
    await settled();
    assert.equal(ran.length, times);
  }
  assert.deepEqual(ran, ['ended runs', 'ended runs']);
  stopping.abort();
  reconnect.emit();
  await settled();
  assert.equal(ran.length, 2);
});

test('with containerd away while the steps run, the ended runs are closed again once they are done', async () => {
  connected = true;
  const gate = Promise.withResolvers();
  during.autostart = () => gate.promise;
  const start = runContainerBootSteps({ log, signal: stopping.signal });
  await settled();
  reconnect.emit();
  await settled();
  assert.deepEqual(ran, ['image names', 'ended runs', 'resume', 'autostart']);
  gate.resolve();
  await start;
  await settled();
  assert.deepEqual(ran, [...ALL, 'ended runs']);
});
