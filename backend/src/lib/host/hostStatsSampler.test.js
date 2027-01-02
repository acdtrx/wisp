import { mock, test } from 'node:test';
import assert from 'node:assert/strict';

import { createHostStatsSampler } from './hostStatsSampler.js';

/** A host whose reads are numbered: a sample answers the two reads it is between. */
function numberedHost() {
  let reads = 0;
  return createHostStatsSampler({
    readHostCounters: () => ({ read: (reads += 1), at: Date.now() }),
    hostStatsSince: (prev, now) => ({ from: prev?.read ?? null, to: now.read, ms: prev && now.at - prev.at }),
  });
}

test("the stream's samples are each since the one before", () => {
  const host = numberedHost();
  assert.deepEqual([host.sampleHostStats(), host.sampleHostStats(), host.sampleHostStats()].map((s) => [s.from, s.to]), [
    [null, 1], [1, 2], [2, 3],
  ]);
});

test('the first sample after a pause in watching is since none, and the next since it', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const host = numberedHost();
  host.sampleHostStats();
  mock.timers.tick(60_000); // the longest a stream's samples can be apart
  assert.equal(host.sampleHostStats().from, 1);
  mock.timers.tick(3_600_000);
  assert.equal(host.sampleHostStats().from, null);
  mock.timers.tick(5_000);
  assert.equal(host.sampleHostStats().from, 3);
  mock.timers.reset();
});

test('a one-off measurement is between two reads of its own, the first one after a start included', async () => {
  const { from, to, ms } = await numberedHost().measureHostStats();
  assert.deepEqual([from, to], [1, 2]);
  assert.ok(ms >= 240 && ms < 2_000, `${ms} ms apart`);
});

test("a one-off measurement neither uses nor moves the stream's last sample", async () => {
  const host = numberedHost();
  host.sampleHostStats();
  const measuring = host.measureHostStats();
  assert.deepEqual([host.sampleHostStats()].map((s) => [s.from, s.to]), [[1, 3]], 'while it measures');
  assert.deepEqual([(await measuring)].map((s) => [s.from, s.to]), [[2, 4]]);
  assert.deepEqual([host.sampleHostStats()].map((s) => [s.from, s.to]), [[3, 5]], 'after it');
});
