/*
 * The host's figures from /proc and /sys, with the files faked (node --test
 * --experimental-test-module-mocks): what the counters of two reads become.
 */
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';

const absent = () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); };
/** The faked files, by path; any other is absent, as is every directory. */
let files = {};
mock.module('node:fs', {
  exports: {
    readFileSync: (path) => files[path] ?? absent(),
    readdirSync: absent,
    realpathSync: absent,
    existsSync: (path) => path === '/sys/class/net/eno1/device',
  },
});

const { readHostCounters, hostStatsSince } = await import('./procStats.js');

const RAPL = '/sys/class/powercap/intel-rapl/intel-rapl:0/energy_uj';
const MB = 1048576;

/** Two cores' CPU times, `busy` and `idle` ticks each, and the other counters so far. */
function hostFiles({ cores, readMB, rxMB, energyUj }) {
  const line = (label, busy, idle) => `${label} ${busy} 0 0 ${idle} 0 0 0 0`;
  const sum = (i) => cores.reduce((total, core) => total + core[i], 0);
  return {
    '/proc/stat': [line('cpu ', sum(0), sum(1)), ...cores.map(([busy, idle], i) => line(`cpu${i}`, busy, idle))].join('\n'),
    '/proc/diskstats': [
      `259 0 nvme0n1 1 0 ${readMB * 2048} 0 1 0 0 0 0 0 0`,
      `259 1 nvme0n1p1 1 0 ${readMB * 2048} 0 1 0 0 0 0 0 0`,
    ].join('\n'),
    '/proc/net/dev': `  eno1: ${rxMB * MB} 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n   br0: ${rxMB * MB} 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0`,
    ...(energyUj == null ? {} : { [RAPL]: String(energyUj) }),
  };
}

test('CPU use, power and the disk and network rates are over the time between the two reads', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  files = hostFiles({ cores: [[100, 900], [100, 900]], readMB: 10, rxMB: 40, energyUj: 5_000_000 });
  const before = readHostCounters();
  mock.timers.tick(250);
  files = hostFiles({ cores: [[120, 905], [105, 920]], readMB: 11, rxMB: 42, energyUj: 10_000_000 });
  const stats = hostStatsSince(before, readHostCounters());
  assert.deepEqual(stats.cpu, { percent: 50, perCore: [80, 20] });
  assert.equal(stats.cpuPowerWatts, 20);
  assert.deepEqual(stats.disk, { readMBs: 4, writeMBs: 0 }, 'a partition is not counted beside its disk');
  assert.deepEqual(stats.net, { rxMBs: 8, txMBs: 0 }, 'a bridge is not counted beside its NIC');
});

test('a counter that cannot be read, or no earlier read, gives no figure of its own', () => {
  files = hostFiles({ cores: [[100, 900]], readMB: 10, rxMB: 40 });
  const first = hostStatsSince(null, readHostCounters());
  assert.deepEqual([first.cpu, first.cpuPowerWatts, first.disk, first.net], [
    { percent: null, perCore: [null] }, null, { readMBs: null, writeMBs: null }, { rxMBs: null, txMBs: null },
  ]);
  const before = readHostCounters();
  files = {};
  const unread = hostStatsSince(before, readHostCounters());
  assert.deepEqual([unread.cpu, unread.cpuPowerWatts, unread.disk], [{ percent: null, perCore: [] }, null, { readMBs: null, writeMBs: null }]);
});
