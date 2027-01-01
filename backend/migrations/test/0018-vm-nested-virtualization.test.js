/*
 * 0018 against the real vmManager facade, its Linux side, over a stand-in system bus that
 * answers for libvirt. So a member the facade does not have fails here, and not at a
 * host's update.
 */
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';

mock.method(os, 'platform', () => 'linux');
syncBuiltinESMExports();

/** What the bus has: each object path's interfaces, by name. Set by `host`. */
let objects;
mock.module('dbus-next', {
  exports: {
    default: {
      systemBus: () => ({
        on() {},
        once() {},
        disconnect() {},
        getProxyObject: async (_service, path) => ({ getInterface: (name) => objects.get(path)[name] }),
      }),
    },
  },
});

const vmManager = await import('../../src/lib/vmManager/index.js');
const { run } = await import('../0018-vm-nested-virtualization.js');

const SHUTOFF = 5;
const PROPERTIES = 'org.freedesktop.DBus.Properties';
const pathOf = (name) => `/org/libvirt/QEMU/domain/_${name}`;
const TOPOLOGY = '<topology sockets="1" dies="1" cores="2" threads="1"/>';
const hostCpu = (line = '') => `<cpu mode="host-passthrough" check="none" migratable="on">${TOPOLOGY}${line}</cpu>`;

/** Connect to a host of `maker` with a VM for each name of `cpus`, as the runner connects. */
async function host(maker, cpus) {
  const definitions = new Map();
  const defined = [];
  const changes = [];
  const define = (xml) => { definitions.set(xml.match(/<name>([^<]+)</)[1], xml); };
  objects = new Map([['/org/libvirt/QEMU', {
    [PROPERTIES]: { Get: async () => 12_000_000 },
    'org.libvirt.Connect': {
      ListDomains: async () => [...definitions.keys()].map(pathOf),
      DomainLookupByName: async (name) => pathOf(name),
      GetCapabilities: async () => `<capabilities><host><cpu><arch>x86_64</arch><vendor>${maker}</vendor></cpu></host></capabilities>`,
      DomainDefineXML: async (xml) => { define(xml); defined.push(xml); },
    },
  }]]);
  for (const [name, cpu] of Object.entries(cpus)) {
    define(`<domain type="kvm"><name>${name}</name><vcpu>2</vcpu>${cpu}<devices></devices></domain>`);
    objects.set(pathOf(name), {
      'org.libvirt.Domain': { GetState: async () => [SHUTOFF, 0], GetXMLDesc: async () => definitions.get(name) },
      [PROPERTIES]: { Get: async (_iface, prop) => prop === 'Persistent' },
    });
  }
  vmManager.disconnect();
  await vmManager.connect({ watchEvents: false });
  return {
    ctx: {
      vmManager,
      setVMPendingRestart: () => { throw new Error('0018 set a restart flag'); },
      recordChange: (text) => changes.push(text),
    },
    changes,
    defined,
    lines: (name) => [...definitions.get(name).matchAll(/<feature ([^>]*)>/g)].map((m) => m[1].replace(/\/$/, '')),
  };
}

for (const [maker, own, others] of [['Intel', 'vmx', 'svm'], ['AMD', 'svm', 'vmx']]) {
  test(`on ${maker}: no line becomes a disabled ${own}, a required ${others} a required ${own}, and a VM that says ${own} is left`, async () => {
    const { ctx, changes, defined, lines } = await host(maker, {
      silent: hostCpu(),
      other: hostCpu(`<feature policy="require" name="${others}"/>`),
      own: hostCpu(`<feature policy="require" name="${own}"/>`),
      off: hostCpu(`<feature policy="disable" name="${own}"/>`),
    });
    await run(ctx);
    assert.deepEqual(lines('silent'), [`policy="disable" name="${own}"`]);
    assert.deepEqual(lines('other'), [`policy="require" name="${own}"`]);
    assert.deepEqual(changes, [
      `silent: nested virtualization off (${own} disabled)`,
      `other: nested virtualization on (${own} required)`,
    ]);
    assert.equal(defined.length, 2);
    assert.match(defined[0], /<topology sockets="1" dies="1" cores="2" threads="1">/);

    await run(ctx);
    assert.equal(changes.length, 2);
    assert.equal(defined.length, 2);
  });
}

test('a VM with another CPU is left, unless it requires the other maker\'s feature', async () => {
  const { ctx, changes } = await host('Intel', {
    model: '<cpu mode="custom"><model>Skylake-Client</model></cpu>',
    without: '<cpu mode="custom"><model>qemu64</model><feature policy="disable" name="svm"/></cpu>',
    none: '',
    asks: '<cpu mode="host-model"><feature policy="require" name="svm"/></cpu>',
  });
  await run(ctx);
  assert.deepEqual(changes, ['asks: nested virtualization on (vmx required)']);
});
