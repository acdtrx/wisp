/*
 * A container's IPv4 address from its /proc/<pid>/net/fib_trie text, and the
 * default bridge from the host's bridges and its /proc/net/route text.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { bridgesDefaultFirst, defaultRouteInterfaceFromText, ipv4CidrFromFibTrieText } from './hostBridges.js';

/** A busybox container's fib_trie on the test host's br0 (2026-11-22), read as the service user. */
const TINI = `Main:
  +-- 0.0.0.0/0 3 0 5
     +-- 0.0.0.0/4 2 0 2
        |-- 0.0.0.0
           /0 universe UNICAST
        +-- 10.79.1.0/24 2 0 1
           |-- 10.79.1.0
              /24 link UNICAST
           |-- 10.79.1.165
              /32 host LOCAL
           |-- 10.79.1.255
              /32 link BROADCAST
     +-- 127.0.0.0/8 2 0 2
        +-- 127.0.0.0/31 1 0 0
           |-- 127.0.0.0
              /8 host LOCAL
           |-- 127.0.0.1
              /32 host LOCAL
        |-- 127.255.255.255
           /32 link BROADCAST
     |-- 169.254.53.53
        /32 link UNICAST
Local:
  +-- 0.0.0.0/0 3 0 5
     +-- 0.0.0.0/4 2 0 2
        |-- 0.0.0.0
           /0 universe UNICAST
        +-- 10.79.1.0/24 2 0 1
           |-- 10.79.1.0
              /24 link UNICAST
           |-- 10.79.1.165
              /32 host LOCAL
           |-- 10.79.1.255
              /32 link BROADCAST
     +-- 127.0.0.0/8 2 0 2
        +-- 127.0.0.0/31 1 0 0
           |-- 127.0.0.0
              /8 host LOCAL
           |-- 127.0.0.1
              /32 host LOCAL
        |-- 127.255.255.255
           /32 link BROADCAST
     |-- 169.254.53.53
        /32 link UNICAST`;

test('the address a container holds, with its on-link prefix', () => {
  assert.equal(ipv4CidrFromFibTrieText(TINI), '10.79.1.165/24');
});

test('loopback, link-local and a namespace with no address give none', () => {
  const loopbackOnly = TINI.split('\n').filter((l) => !/10\.79\.1\.(0|165|255)|\/24 link|10\.79\.1\.0\/24/.test(l)).join('\n');
  assert.equal(ipv4CidrFromFibTrieText(loopbackOnly), null);
  assert.equal(ipv4CidrFromFibTrieText(''), null);
  assert.equal(ipv4CidrFromFibTrieText(undefined), null);
});

test('an address with no on-link route is a /32', () => {
  const text = 'Local:\n  +-- 0.0.0.0/0 3 0 5\n     |-- 192.168.7.9\n        /32 host LOCAL\n';
  assert.equal(ipv4CidrFromFibTrieText(text), '192.168.7.9/32');
});

const ROUTE_HEADER = 'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT';
const route = (iface, { destination = '00000000', flags = '0003', metric = 0, mask = '00000000' } = {}) =>
  `${iface}\t${destination}\t0101A8C0\t${flags}\t0\t0\t${metric}\t${mask}\t0\t0\t0`;
const routes = (...lines) => `${[ROUTE_HEADER, ...lines].join('\n')}\n`;

test('the default route\'s interface, among the other routes', () => {
  const text = routes(
    route('docker0', { destination: '000011AC', flags: '0001', mask: '0000FFFF' }),
    route('br0', { metric: 100 }),
    route('br0', { destination: '0001A8C0', flags: '0001', mask: '00FFFFFF' }),
  );
  assert.equal(defaultRouteInterfaceFromText(text), 'br0');
});

test('of several default routes the lowest metric is used, never one that is down or rejects', () => {
  assert.equal(defaultRouteInterfaceFromText(routes(
    route('wlan0', { metric: 600 }), route('br1', { metric: 50 }), route('br0', { metric: 100 }),
    route('br2', { metric: 1, flags: '0002' }), route('lo', { metric: 2, flags: '0201' }),
  )), 'br1');
});

test('no default route is null: a /1 to 0.0.0.0 is not one', () => {
  assert.equal(defaultRouteInterfaceFromText(routes()), null);
  assert.equal(defaultRouteInterfaceFromText(routes(route('wg0', { mask: '00000080' }))), null);
});

test('the bridge that holds the default route comes first, whatever its name or place', () => {
  assert.deepEqual(bridgesDefaultFirst(['docker0', 'virbr0', 'br0'], { routeInterface: 'br0' }), ['br0', 'docker0', 'virbr0']);
  assert.deepEqual(bridgesDefaultFirst(['br0', 'br0-vlan10'], { routeInterface: 'br0-vlan10' }), ['br0-vlan10', 'br0']);
});

test('WISP_DEFAULT_BRIDGE comes before the default route, a VLAN bridge too', () => {
  assert.deepEqual(bridgesDefaultFirst(['br0', 'br0-vlan10'], { override: 'br0-vlan10', routeInterface: 'br0' }), ['br0-vlan10', 'br0']);
});

test('with the default route on no bridge, the first that is neither VLAN-style nor virbr', () => {
  const none = { override: '', routeInterface: 'eth0' };
  assert.deepEqual(bridgesDefaultFirst(['virbr0', 'br0-vlan10', 'br0'], none), ['br0', 'br0-vlan10', 'virbr0']);
  assert.deepEqual(bridgesDefaultFirst(['virbr0', 'br0-vlan10'], none), ['virbr0', 'br0-vlan10']);
  assert.deepEqual(bridgesDefaultFirst(['br0-vlan10'], none), ['br0-vlan10']);
  assert.deepEqual(bridgesDefaultFirst([], none), []);
});
