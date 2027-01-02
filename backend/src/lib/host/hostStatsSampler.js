import { setTimeout as delay } from 'node:timers/promises';

import { sampleForRate } from '../base/index.js';

/** How long a one-off measurement watches the host's counters. */
const MEASURE_MS = 250;

/**
 * The two ways to take the host's figures. CPU use, power and the disk and
 * network rates are what the host's counters did between two reads of them,
 * so the two ways differ in which read the figures are since. The platform
 * gives `readHostCounters()`, the counters and when they were read (`at`), and
 * `hostStatsSince(prev, counters)`, every figure, the rates over the time
 * between the two (`prev` null: none to give).
 */
export function createHostStatsSampler({ readHostCounters, hostStatsSince }) {
  let last = null;

  return {
    /** The events stream's: since its own last sample, unless that is from before a pause in watching. */
    sampleHostStats() {
      const prev = last;
      last = readHostCounters();
      return hostStatsSince(sampleForRate(prev, last.at), last);
    },

    /** A one-off reader's: over a short time of its own, apart from the stream's samples. */
    async measureHostStats() {
      const prev = readHostCounters();
      await delay(MEASURE_MS);
      return hostStatsSince(prev, readHostCounters());
    },
  };
}
