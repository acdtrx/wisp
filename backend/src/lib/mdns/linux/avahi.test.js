/*
 * The mDNS bus reopen after a system bus failure, and the retry of a registration
 * avahi did not answer, with dbus-next faked (node --test
 * --experimental-test-module-mocks) and the clock mocked: each fake bus is healthy,
 * or fails as soon as it is made, as the test says.
 */
import { EventEmitter } from 'node:events';
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';

const fake = { healthy: true, answersGroups: true, buses: [] };

let groupSeq = 0;

class FakeBus extends EventEmitter {
  constructor() {
    super();
    this.healthy = fake.healthy;
    /** dbus-next's private connection, which emits 'end' when the socket closes. */
    this._connection = new EventEmitter();
    /** Whether EntryGroupNew answers on this bus (false: it hangs, as on a dead bus). */
    this.answersGroups = fake.answersGroups;
    /** What avahi refuses an EntryGroupNew with on this bus, or null. */
    this.refusal = null;
    /** When each EntryGroupNew was asked for, in s. */
    this.groupsAsked = [];
    /** group path -> the calls made on it */
    this.groups = new Map();
    fake.buses.push({ bus: this, at: Date.now() });
    // A bus that cannot connect reports it as an 'error', as dbus-next does.
    if (!this.healthy) queueMicrotask(() => this.emit('error', new Error('connect ENOENT /run/dbus/system_bus_socket')));
  }

  async getProxyObject(name, path) {
    if (!this.healthy) throw new Error('not connected');
    const iface = new EventEmitter();
    if (name === 'org.freedesktop.Avahi' && path === '/') {
      iface.GetHostNameFqdn = async () => 'mi-nest.local';
      iface.EntryGroupNew = () => {
        this.groupsAsked.push(Date.now() / 1000);
        if (this.refusal) return Promise.reject(this.refusal);
        return this.answersGroups
          ? Promise.resolve(`/Client1/EntryGroup${++groupSeq}`)
          : new Promise(() => { /* a dead bus never answers */ });
      };
    } else if (name === 'org.freedesktop.Avahi') {
      const calls = [];
      this.groups.set(path, calls);
      iface.AddAddress = async (...args) => { calls.push(['AddAddress', args[3], args[4]]); };
      iface.AddService = async (...args) => { calls.push(['AddService', args[3], args[7]]); };
      iface.Commit = async () => { calls.push(['Commit']); };
      iface.Free = async () => { calls.push(['Free']); };
    }
    return { getInterface: () => iface };
  }

  async call() {
    if (!this.healthy) throw new Error('not connected');
  }

  disconnect() {}
}

mock.module('dbus-next', {
  exports: { default: { systemBus: () => new FakeBus(), Message: class { constructor(fields) { Object.assign(this, fields); } } } },
});
mock.module(new URL('./forwarder.js', import.meta.url).href, {
  exports: { startForwarder: async () => {}, stopForwarder: async () => {} },
});
mock.timers.enable({ apis: ['setTimeout', 'Date'] });

const {
  configure, connect, disconnect, registerAddress, deregisterAddress, registerService,
} = await import('./avahi.js');
const log = { debug() {}, info() {}, warn() {}, error() {} };

/** Let promises settle between fake clock steps. */
async function settle() {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
}

/** Advance the fake clock second by second for `seconds`, settling after each. */
async function advance(seconds) {
  for (let i = 0; i < seconds; i++) {
    mock.timers.tick(1000);
    await settle();
  }
}

test('a bus that fails is reopened, and a reopen that succeeds ends the retries', async () => {
  fake.healthy = true;
  fake.buses.length = 0;
  configure({ logger: log });
  await connect();
  assert.equal(fake.buses.length, 1);
  fake.buses[0].bus.emit('error', new Error('write EPIPE'));
  await settle();
  await advance(2);
  assert.equal(fake.buses.length, 2, 'reopened after 2 s');
  await advance(600);
  assert.equal(fake.buses.length, 2, 'no further reopen once one succeeded');
  await disconnect();
});

test('a bus that keeps failing is retried on a backoff capped at 30 s, never faster', async () => {
  fake.healthy = true;
  fake.buses.length = 0;
  configure({ logger: log });
  await connect();
  fake.healthy = false;
  const failedAt = Date.now();
  fake.buses[0].bus.emit('error', new Error('write EPIPE'));
  await settle();
  await advance(300);
  const times = [failedAt, ...fake.buses.slice(1).map((b) => b.at)];
  const gaps = times.slice(1).map((t, i) => (t - times[i]) / 1000);
  assert.deepEqual(gaps.slice(0, 5), [2, 4, 8, 16, 30]);
  for (const gap of gaps.slice(5)) assert.equal(gap, 30);
  assert.ok(gaps.length >= 9, `${gaps.length} reopens in 300 s`);
  fake.healthy = true;
  await advance(30);
  const count = fake.buses.length;
  await advance(300);
  assert.equal(fake.buses.length, count, 'the loop ends once the bus is back');
  await disconnect();
});

test('a bus that fails after disconnect is not reopened', async () => {
  fake.healthy = true;
  fake.buses.length = 0;
  configure({ logger: log });
  await connect();
  const { bus } = fake.buses[0];
  await disconnect();
  bus.emit('error', new Error('write EPIPE'));
  await advance(120);
  assert.equal(fake.buses.length, 1);
});

test("the bus connection's 'end' (its socket closed) sets off the same reopen", async () => {
  fake.healthy = true;
  fake.buses.length = 0;
  configure({ logger: log });
  await connect();
  fake.buses[0].bus._connection.emit('end');
  await settle();
  await advance(2);
  assert.equal(fake.buses.length, 2);
  await advance(120);
  assert.equal(fake.buses.length, 2);
  await disconnect();
});

test('a register in flight when the bus fails is published by the reopen, and not undone when it fails', async () => {
  fake.healthy = true;
  fake.answersGroups = false;
  fake.buses.length = 0;
  configure({ logger: log });
  await connect();
  const inFlight = registerAddress('mi-c', 'mi-c', '10.0.0.5/24', null);
  await settle();
  fake.answersGroups = true;
  fake.buses[0].bus.emit('error', new Error('write EPIPE'));
  await settle();
  await advance(2);
  const reopened = fake.buses[1].bus;
  const published = () => [...reopened.groups.values()].filter((calls) => (
    calls.some((c) => c[0] === 'AddAddress' && c[1] === 'mi-c.local' && c[2] === '10.0.0.5')
    && calls.some((c) => c[0] === 'Commit')
    && !calls.some((c) => c[0] === 'Free')
  ));
  assert.equal(published().length, 1, 'the reopen published the entry');
  // The first register's bounded call gives up on the dead bus after 5 s.
  await advance(10);
  assert.equal(await inFlight, null);
  assert.equal(published().length, 1, 'still published after the stale register failed');
  await disconnect();
});

/** A connected module whose avahi hangs: its bus, and what the journal got. */
async function connectToHungAvahi() {
  fake.healthy = true;
  fake.answersGroups = false;
  fake.buses.length = 0;
  const journal = [];
  const line = (level) => (fields, text) => journal.push({ level, of: fields.key ?? fields.serviceKey, text });
  configure({ logger: { debug() {}, info: line('info'), warn: line('warn'), error: line('error') } });
  await connect();
  await settle();
  journal.length = 0;
  fake.answersGroups = true;
  return { bus: fake.buses[0].bus, journal };
}

test('an address and a service avahi did not answer in time are tried again every half minute until they hold', async () => {
  const { bus, journal } = await connectToHungAvahi();
  const address = registerAddress('c', 'c', '10.0.0.5/24', null);
  const service = registerService('s', 'my-wisp', '_wisp._tcp', 8080, {}, 'host.local');
  await settle();
  await advance(5);
  assert.deepEqual([await address, await service], [null, false]);
  await advance(100);
  assert.ok(bus.groupsAsked.length >= 4, `${bus.groupsAsked.length} calls`);
  assert.deepEqual(journal.map(({ level, of }) => [level, of]), [['warn', 'c'], ['warn', 's']], 'a line when each first fails, none per attempt');

  bus.answersGroups = true;
  await advance(35);
  const calls = [...bus.groups.values()];
  assert.deepEqual(calls, [
    [['AddAddress', 'c.local', '10.0.0.5'], ['Commit']],
    [['AddService', 'my-wisp', 8080], ['Commit']],
  ]);
  assert.deepEqual(journal.slice(2).map(({ level, of }) => [level, of]), [['info', 'c'], ['info', 's']], 'a line when each holds');

  const asked = bus.groupsAsked.length;
  await advance(120);
  assert.equal(bus.groupsAsked.length, asked, 'no retry once they hold');
  await disconnect();
});

test('a withdrawn name is not tried again, nor any after the disconnect', async () => {
  const { bus } = await connectToHungAvahi();
  registerAddress('gone', 'gone', '10.0.0.5/24', null);
  await settle();
  await advance(5);
  await deregisterAddress('gone');
  await advance(120);
  assert.equal(bus.groupsAsked.length, 1);

  registerAddress('c', 'c', '10.0.0.6/24', null);
  await settle();
  await advance(5);
  await disconnect();
  await advance(120);
  assert.equal(bus.groupsAsked.length, 2);
  assert.equal(fake.buses.length, 1);
});

test('a registration avahi refused is left as it is', async () => {
  const { bus, journal } = await connectToHungAvahi();
  bus.refusal = new Error('Too many objects');
  assert.equal(await registerAddress('c', 'c', '10.0.0.5/24', null), null);
  await advance(120);
  assert.equal(bus.groupsAsked.length, 1);
  assert.deepEqual(journal.map(({ level, of }) => [level, of]), [['warn', 'c']]);
  await disconnect();
});
