/*
 * A device the guest gives up after the detach was accepted, with the domain's DBus
 * object faked: libvirt-dbus tells of it on that object alone.
 */
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { attachDomainSubscription, connectionState, detachDomainSubscription } from './vmManagerConnection.js';
import { subscribeVMChange } from './vmManagerChange.js';

const PATH = '/org/libvirt/QEMU/domain/_1';

test("a device the guest gives up announces the VM's change, while the VM is listened to", async () => {
  const iface = new EventEmitter();
  connectionState.bus = {};
  connectionState.domainProxyCache.set(PATH, { iface });
  const changed = [];
  const unsubscribe = subscribeVMChange((name) => changed.push(name));

  await attachDomainSubscription(PATH, 'v');
  await attachDomainSubscription(PATH, 'v'); // each pass over the VM list attaches again
  iface.emit('DeviceRemoved', 'hostdev0');
  assert.deepEqual(changed, ['v']);

  detachDomainSubscription(PATH);
  iface.emit('DeviceRemoved', 'hostdev1');
  assert.deepEqual(changed, ['v']);
  unsubscribe();
});
