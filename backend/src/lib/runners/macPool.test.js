import { test } from 'node:test';
import assert from 'node:assert/strict';

import { firstFreeMac, poolMac, taskIdForMac } from './macPool.js';

const HOST = '0123456789abcdef0123456789abcdef';

test('a pool address is fixed for a host and an index, and another host\'s are others', () => {
  assert.equal(poolMac(HOST, 0), poolMac(HOST, 0));
  assert.notEqual(poolMac(HOST, 0), poolMac(HOST, 1));
  assert.notEqual(poolMac(HOST, 0), poolMac('fedcba9876543210fedcba9876543210', 0));
});

test('every pool address is unicast, locally administered and never under 52:54:00', () => {
  for (let i = 0; i < 2000; i++) {
    const mac = poolMac(HOST, i);
    assert.match(mac, /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/);
    const first = parseInt(mac.slice(0, 2), 16);
    assert.equal(first & 0x01, 0, `${mac} is unicast`);
    assert.equal(first & 0x02, 0x02, `${mac} is locally administered`);
    assert.ok(!mac.startsWith('52:54:00'), mac);
  }
});

test('a run takes the first address no run that is on holds: one at a time uses one, two at once two', () => {
  const first = firstFreeMac(HOST, new Set());
  assert.equal(first, poolMac(HOST, 0));
  // One at a time, five times over: the address is given back at each end.
  for (let i = 0; i < 5; i++) assert.equal(firstFreeMac(HOST, new Set()), first);
  // Two at once.
  const second = firstFreeMac(HOST, new Set([first]));
  assert.equal(second, poolMac(HOST, 1));
  // The first ends while the second is on: the next run takes the first again.
  assert.equal(firstFreeMac(HOST, new Set([second])), first);
});

test('a run\'s task id is its address\'s hex, a name the helpers take', () => {
  assert.equal(taskIdForMac('0a:5b:6c:7d:8e:9f'), 'run-0a5b6c7d8e9f');
  assert.match(taskIdForMac(poolMac(HOST, 3)), /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/);
});
