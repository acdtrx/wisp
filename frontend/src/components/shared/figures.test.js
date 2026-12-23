import { test } from 'node:test';
import assert from 'node:assert/strict';

import { cardLines, cpuFigure, meterFill, rowUnits } from './figures.js';

const vmIdentity = (ip, hostname, uptime) => [
  { label: 'Address', value: ip, mono: true, copy: true },
  { label: 'Host name', value: hostname },
  { label: 'Uptime', value: uptime, prefix: 'up', keep: true },
];
const vmLive = [
  { label: 'CPU', value: '5.8%', slot: '99.9%', percent: 5.8 },
  { label: 'Disk', value: 'r', slot: 's', unit: 'MB/s', phone: { value: 'p', slot: 's' } },
  { label: 'Net', value: 'r', slot: 's', unit: 'MB/s', phone: { value: 'p', slot: 's' } },
];

test("a running VM's card: address with its copy button, host name, uptime; CPU with a meter, the rates with their unit", () => {
  const lines = cardLines({ identity: vmIdentity('10.0.0.5', 'zz-demo', '20m'), live: vmLive });
  assert.deepEqual(lines.identity, [
    { label: 'Address', value: '10.0.0.5', mono: true, copy: true },
    { label: 'Host name', value: 'zz-demo', mono: false, copy: false },
    { label: 'Uptime', value: '20m', mono: false, copy: false },
  ]);
  assert.deepEqual(lines.live, [
    { label: 'CPU', unit: null, value: '5.8%', meter: 5.8 },
    { label: 'Disk', unit: 'MB/s', value: 'r', meter: null },
    { label: 'Net', unit: 'MB/s', value: 'r', meter: null },
  ]);
});

test("a CPU the stream's first sample does not have yet is a dash that keeps its line and its meter", () => {
  assert.deepEqual(cardLines({ live: [cpuFigure(null), cpuFigure(0), cpuFigure(12.34)] }).live, [
    { label: 'CPU', unit: null, value: '—', meter: 0 },
    { label: 'CPU', unit: null, value: '0.0%', meter: 0 },
    { label: 'CPU', unit: null, value: '12.3%', meter: 12.34 },
  ]);
});

test('a value Wisp does not have is left out with its line', () => {
  const lines = cardLines({
    identity: vmIdentity(null, null, '1m'),
    live: [{ label: 'CPU', value: null, slot: '99.9%', percent: null }, vmLive[1]],
  });
  assert.deepEqual(lines.identity.map((l) => l.label), ['Uptime']);
  assert.deepEqual(lines.live.map((l) => l.label), ['Disk']);
});

test("a container's memory has a meter only with a limit", () => {
  const memory = (percent) => ({ label: 'Memory', value: '12 MB', slot: '999 / 999 MB', percent });
  assert.equal(cardLines({ live: [memory(4.7)] }).live[0].meter, 4.7);
  assert.equal(cardLines({ live: [memory(null)] }).live[0].meter, null);
});

test('no figures, no lines', () => {
  assert.deepEqual(cardLines({}), { identity: [], live: [] });
});

test("a meter's fill is held to its width", () => {
  assert.equal(meterFill(-3), 0);
  assert.equal(meterFill(42.5), 42.5);
  assert.equal(meterFill(130), 100);
});

test('the row writes a run of figures in one unit once, after the last', () => {
  assert.deepEqual(rowUnits(vmLive), [null, null, 'MB/s']);
  assert.deepEqual(rowUnits([{ unit: 'MB/s' }, { unit: 'GB' }, {}]), ['MB/s', 'GB', null]);
});
