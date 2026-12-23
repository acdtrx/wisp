/*
 * A transient domain (`virsh create`: running, no saved definition) is not Wisp's:
 * against a stand-in libvirt (the Connect interface and each domain's proxies, set
 * where the manager looks them up), it is not listed, its name answers VM_NOT_FOUND,
 * and the name stays taken.
 */
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { connectionState } from './vmManagerConnection.js';
import { setVmManagerPaths } from './vmManagerPaths.js';
import { planBackupRestore } from './vmManagerBackup.js';
import { renameVM, updateVMConfig } from './vmManagerConfig.js';
import { assertVMNameAvailable, createVM, deleteVM } from './vmManagerCreate.js';
import { attachISO } from './vmManagerIso.js';
import { assertVMState } from './vmManagerLifecycle.js';
import { getRunningVMAllocations, getVMConfig, listVMs, refreshVMListCache, resolveVM } from './vmManagerList.js';
import { getVMStats, getVNCPort } from './vmManagerStats.js';
import { attachUSBDevice } from './vmManagerUsb.js';

const RUNNING = 1;
const SHUTOFF = 5;
const LIST_PERSISTENT = 4;
const pathOf = (name) => `/org/libvirt/QEMU/domain/_${name}`;

/** The domains by name (`{ saved, state }`), and the calls that change or question one. */
const domains = new Map();
let calls;

const root = mkdtempSync(path.join(tmpdir(), 'wisp-transient-test-'));
const vmsPath = path.join(root, 'vms');
after(() => rmSync(root, { recursive: true, force: true }));

function addDomain(name, { saved, state }) {
  domains.set(name, { saved, state });
  const record = (call) => async () => { calls.push(`${call} ${name}`); };
  connectionState.domainProxyCache.set(pathOf(name), {
    iface: {
      GetXMLDesc: async () => `<domain type="kvm"><name>${name}</name><uuid>${name}</uuid><memory unit="KiB">262144</memory><vcpu>1</vcpu><devices><graphics type="vnc" port="5900"/></devices></domain>`,
      GetState: async () => [domains.get(name).state, 0],
      Rename: record('Rename'), Destroy: record('Destroy'), Undefine: record('Undefine'),
      UpdateDevice: record('UpdateDevice'), AttachDevice: record('AttachDevice'),
    },
    props: {
      Get: async (_iface, prop) => {
        if (prop !== 'Persistent') return false;
        calls.push(`Persistent ${name}`);
        return domains.get(name).saved;
      },
    },
  });
}

/** Have the cached list read again, as a DomainEvent does, and wait for the read. */
async function domainEvent() {
  refreshVMListCache();
  await new Promise((resolve) => setTimeout(resolve, 20));
}

beforeEach(async () => {
  domains.clear();
  connectionState.domainProxyCache.clear();
  connectionState.connectIface = {
    ListDomains: async (flags) => {
      assert.equal(flags, LIST_PERSISTENT);
      return [...domains].filter(([, d]) => d.saved).map(([name]) => pathOf(name));
    },
    DomainLookupByName: async (name) => {
      if (!domains.has(name)) throw new Error(`Domain not found: no domain with matching name '${name}'`);
      return pathOf(name);
    },
    DomainDefineXML: async () => { calls.push('DomainDefineXML'); },
  };
  setVmManagerPaths({ vmsPath });
  rmSync(vmsPath, { recursive: true, force: true });
  mkdirSync(vmsPath, { recursive: true });
  addDomain('mine', { saved: true, state: SHUTOFF });
  addDomain('guest', { saved: false, state: RUNNING });
  calls = [];
  await domainEvent();
});

test('it is not listed and not counted as running', async () => {
  assert.deepEqual((await listVMs()).map((vm) => vm.name), ['mine']);
  assert.deepEqual(await getRunningVMAllocations(), { vcpus: 0, memoryBytes: 0, count: 0 });
});

test('its name answers VM_NOT_FOUND as an unknown one does, and nothing is done to it', async () => {
  for (const name of ['guest', 'nobody']) {
    const notFound = { code: 'VM_NOT_FOUND', message: `VM "${name}" not found` };
    await assert.rejects(getVMConfig(name), notFound);
    await assert.rejects(getVMStats(name), notFound);
    await assert.rejects(getVNCPort(name), notFound);
    await assert.rejects(assertVMState(name, 'exists'), notFound);
    await assert.rejects(updateVMConfig(name, { vcpus: 2 }), notFound);
    await assert.rejects(renameVM(name, 'other'), notFound);
    await assert.rejects(attachISO(name, 'sdc', '/x.iso'), notFound);
    await assert.rejects(attachUSBDevice(name, '1234', '5678'), notFound);
    await assert.rejects(deleteVM(name, true), notFound);
  }
  assert.deepEqual([...new Set(calls)], ['Persistent guest']);
});

test('a VM the cached list holds is looked up without asking whether it is defined', async () => {
  assert.equal(await resolveVM('mine'), pathOf('mine'));
  assert.deepEqual(calls, []);
});

test('its name is taken: a create, a restore and a rename to it are VM_EXISTS, nothing written or defined', async () => {
  const taken = { code: 'VM_EXISTS' };
  const backup = path.join(root, 'backup');
  mkdirSync(backup, { recursive: true });
  writeFileSync(path.join(backup, 'manifest.json'), '{}');
  await assert.rejects(assertVMNameAvailable('guest'), taken);
  await assert.rejects(createVM({ name: 'guest', disk: { type: 'none' } }), taken);
  await assert.rejects(planBackupRestore(backup, 'guest'), taken);
  await assert.rejects(renameVM('mine', 'guest'), taken);
  assert.deepEqual(calls, []);
  assert.deepEqual(readdirSync(vmsPath), []);
});

test('defined (`virsh define`) it is a VM; undefined while it runs it is one no more', async () => {
  domains.get('guest').saved = true;
  assert.equal(await resolveVM('guest'), pathOf('guest'), 'before the list is read again');
  await domainEvent();
  assert.deepEqual((await listVMs()).map((vm) => vm.name), ['mine', 'guest']);
  assert.equal((await getRunningVMAllocations()).count, 1);

  domains.get('guest').saved = false;
  await domainEvent();
  assert.deepEqual((await listVMs()).map((vm) => vm.name), ['mine']);
  await assert.rejects(resolveVM('guest'), { code: 'VM_NOT_FOUND' });
});
