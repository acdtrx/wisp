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
  const warned = [];
  const libvirt = { refuses: null, gone: false };
  const define = (xml) => { definitions.set(xml.match(/<name>([^<]+)</)[1], xml); };
  objects = new Map([['/org/libvirt/QEMU', {
    [PROPERTIES]: { Get: async () => 12_000_000 },
    'org.libvirt.Connect': {
      ListDomains: async () => [...definitions.keys()].map(pathOf),
      DomainLookupByName: async (name) => pathOf(name),
      GetCapabilities: async () => `<capabilities><host><cpu><arch>x86_64</arch>${maker ? `<vendor>${maker}</vendor>` : ''}</cpu></host></capabilities>`,
      DomainDefineXML: async (xml) => {
        if (libvirt.refuses && xml.includes(`<name>${libvirt.refuses}</name>`)) {
          throw new Error("invalid argument: Emulator '/usr/bin/qemu-system-x86_64' does not support virt type 'kvm'");
        }
        define(xml);
        defined.push(xml);
      },
    },
  }]]);
  for (const [name, cpu] of Object.entries(cpus)) {
    define(`<domain type="kvm"><name>${name}</name><vcpu>2</vcpu>${cpu}<devices></devices></domain>`);
    objects.set(pathOf(name), {
      'org.libvirt.Domain': { GetState: async () => [SHUTOFF, 0], GetXMLDesc: async () => definitions.get(name) },
      [PROPERTIES]: {
        Get: async (_iface, prop) => {
          if (libvirt.gone) throw new Error('Failed to connect socket');
          return prop === 'Persistent';
        },
      },
    });
  }
  vmManager.disconnect();
  await vmManager.connect({ watchEvents: false });
  return {
    ctx: {
      vmManager,
      log: { warn: (fields, text) => warned.push(text ? `${fields.vm}: ${fields.err}` : fields) },
      setVMPendingRestart: () => { throw new Error('0018 set a restart flag'); },
      recordChange: (text) => changes.push(text),
    },
    libvirt,
    changes,
    warned,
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

test('a VM whose CPU libvirt models on the host\'s is settled as one with the host\'s', async () => {
  const { ctx, changes } = await host('Intel', {
    silent: '<cpu mode="host-model" check="partial"/>',
    asks: '<cpu mode="host-model"><feature policy="require" name="svm"/></cpu>',
  });
  await run(ctx);
  assert.deepEqual(changes, ['silent: nested virtualization off (vmx disabled)', 'asks: nested virtualization on (vmx required)']);
});

test('a VM with a named CPU model, or none, is left, unless it requires the other maker\'s feature', async () => {
  const { ctx, changes } = await host('Intel', {
    model: '<cpu mode="custom"><model>Skylake-Client</model></cpu>',
    without: '<cpu mode="custom"><model>qemu64</model><feature policy="disable" name="svm"/></cpu>',
    none: '',
    asks: '<cpu mode="custom"><model>EPYC</model><feature policy="require" name="svm"/></cpu>',
  });
  await run(ctx);
  assert.deepEqual(changes, ['asks: nested virtualization on (vmx required)']);
});

test('a VM libvirt refuses is logged and left, and the next ones are settled', async () => {
  const { ctx, libvirt, changes, warned, lines } = await host('Intel', { stuck: hostCpu(), next: hostCpu() });
  libvirt.refuses = 'stuck';
  await run(ctx);
  assert.deepEqual(lines('stuck'), []);
  assert.deepEqual(changes, ['next: nested virtualization off (vmx disabled)']);
  assert.equal(warned.length, 1);
  assert.match(warned[0], /^stuck: .*does not support virt type 'kvm'/);
});

test('a libvirt that goes away at a define fails the migration', async () => {
  const { ctx, libvirt } = await host('Intel', { web: hostCpu() });
  const connect = objects.get('/org/libvirt/QEMU')['org.libvirt.Connect'];
  connect.DomainDefineXML = async () => { libvirt.gone = true; throw new Error('Failed to connect socket'); };
  await assert.rejects(run(ctx), { code: 'LIBVIRT_ERROR' });
});

test('on a host whose processor\'s maker libvirt does not name, every VM is left and the log says why once', async () => {
  const { ctx, changes, warned, defined } = await host(null, { one: hostCpu(), two: hostCpu() });
  await run(ctx);
  assert.deepEqual([changes, defined], [[], []]);
  assert.equal(warned.length, 1);
  assert.match(warned[0], /does not name the maker/);
});
