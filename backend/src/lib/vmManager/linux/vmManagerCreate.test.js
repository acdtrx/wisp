/*
 * What createVM defines, and deleteVM's stop before the undefine, with libvirt
 * faked: the connection module is mocked (node --test --experimental-test-module-mocks).
 */
import { after, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { vmError } from '../vmManagerShared.js';

const RUNNING = 1;
const SHUTOFF = 5;
/** The faked domain: its state as each GetState read answers it, and the calls made. */
const domain = { states: [], destroyFails: false, calls: [] };

const iface = {
  Destroy: async () => {
    domain.calls.push('Destroy');
    if (domain.destroyFails) throw new Error('Requested operation is not valid: domain is not running');
  },
  Undefine: async (flags) => { domain.calls.push(['Undefine', flags]); },
};

/** The XML createVM defined, and the bridge the host gives by default. */
let defined;
let defaultBridge;
/** The maker of the host's processor, as libvirt names it; null: it does not. */
let hostCpuMaker;

const url = (file) => new URL(file, import.meta.url).href;
mock.module(url('./vmManagerConnection.js'), {
  exports: {
    connectionState: {
      vmStartTimes: new Map(), prevVMStats: new Map(), logger: null,
      connectIface: {
        DomainDefineXML: async (xml) => { defined = xml; },
        GetCapabilities: async () => `<capabilities><host><cpu>${hostCpuMaker ? `<vendor>${hostCpuMaker}</vendor>` : ''}</cpu></host></capabilities>`,
      },
    },
    vmError,
    generateMAC: () => '52:54:00:00:00:01',
    domainExists: async () => false,
    getDomainState: async () => {
      const code = domain.states.length > 1 ? domain.states.shift() : domain.states[0];
      return { code };
    },
    getDomainXML: async () => '<domain><name>v</name><os><type>hvm</type></os></domain>',
    getDomainObjAndIface: async () => ({ iface }),
    getLibvirtInterface: async () => ({}),
  },
});
mock.module(url('../../storage/index.js'), {
  exports: {
    resizeDisk: async () => {}, copyAndConvert: async () => {}, getDiskInfo: async () => ({}),
    imageFormatForFile: async () => 'qcow2', inspectDiskImage: async () => {},
    makeDiskImageGroupWritable: async () => {},
  },
});
mock.module(url('../../networking/index.js'), { exports: { getDefaultBridge: async () => defaultBridge } });
mock.module(url('./vmManagerList.js'), {
  exports: { refreshVMListCache: () => {}, resolveVM: async () => '/org/libvirt/QEMU/domain/_v' },
});

const { setVmManagerPaths } = await import('./vmManagerPaths.js');
const { createVM, deleteVM } = await import('./vmManagerCreate.js');
const { parseDomainRaw, parseVMFromXML } = await import('./vmManagerXml.js');
const vmsPath = mkdtempSync(path.join(tmpdir(), 'wisp-vm-create-test-'));
setVmManagerPaths({ vmsPath });
after(() => rmSync(vmsPath, { recursive: true, force: true }));

beforeEach(() => {
  domain.states = [];
  domain.destroyFails = false;
  domain.calls = [];
  defined = undefined;
  defaultBridge = 'br0';
  hostCpuMaker = 'Intel';
});

test('a VM that finished shutting down as its Destroy ran is deleted', async () => {
  domain.states = [RUNNING, SHUTOFF];
  domain.destroyFails = true;
  await deleteVM('v', false);
  assert.deepEqual(domain.calls.map((c) => (Array.isArray(c) ? c[0] : c)), ['Destroy', 'Undefine']);
});

test('a VM still running after a failed Destroy is not deleted', async () => {
  domain.states = [RUNNING, RUNNING];
  domain.destroyFails = true;
  await assert.rejects(deleteVM('v', false), (err) => err.code === 'LIBVIRT_ERROR' && err.message.includes('Failed to stop VM "v"'));
  assert.deepEqual(domain.calls, ['Destroy']);
});

test('a shut off VM is undefined without a Destroy', async () => {
  domain.states = [SHUTOFF];
  await deleteVM('v', false);
  assert.deepEqual(domain.calls.map((c) => (Array.isArray(c) ? c[0] : c)), ['Undefine']);
});

/** createVM's definition of `spec`, parsed. */
async function definitionOf(spec) {
  await createVM({ vcpus: 2, memoryMiB: 1024, disk: { type: 'none' }, ...spec });
  return parseDomainRaw(defined).domain;
}

test('every VM is made on Q35 with the host\'s CPU', async () => {
  await definitionOf({ name: 'hardware' });
  const vm = parseVMFromXML(defined);
  assert.deepEqual([vm.machineType, vm.cpuMode, vm.cpuTopology.cores], ['q35', 'host-passthrough', 2]);
});

test('nested virtualization is written either way, as the host processor\'s feature, and is off unless asked for', async () => {
  for (const [maker, name] of [['Intel', 'vmx'], ['AMD', 'svm']]) {
    hostCpuMaker = maker;
    for (const [spec, policy] of [[{}, 'disable'], [{ nestedVirt: false }, 'disable'], [{ nestedVirt: true }, 'require']]) {
      const dom = await definitionOf({ name: `nested-${maker}-${policy}-${Object.keys(spec).length}`, ...spec });
      assert.deepEqual(dom.cpu.feature, [{ '@_policy': policy, '@_name': name }]);
    }
  }
});

test('a VM is made on a host whose processor\'s maker libvirt does not name, with no word of nested virtualization', async () => {
  hostCpuMaker = null;
  const dom = await definitionOf({ name: 'nested-unknown', nestedVirt: true });
  assert.equal('feature' in dom.cpu, false);
});

test('a Secure Boot VM asks libvirt for a firmware with Secure Boot and its keys enrolled, a UEFI one for none', async () => {
  const features = (dom) => Object.fromEntries(dom.os.firmware.feature.map((f) => [f['@_name'], f['@_enabled']]));
  const secure = await definitionOf({ name: 'secure', firmware: 'uefi-secure' });
  assert.equal(secure.os['@_firmware'], 'efi');
  assert.deepEqual(features(secure), { 'secure-boot': 'yes', 'enrolled-keys': 'yes' });
  assert.equal(secure.os.nvram, path.join(vmsPath, 'secure', 'VARS.fd'));
  assert.deepEqual(features(await definitionOf({ name: 'plain', firmware: 'uefi' })), { 'secure-boot': 'no' });
  assert.equal('@_firmware' in (await definitionOf({ name: 'bios', firmware: 'bios' })).os, false);
});

test('a disk on the scsi bus brings its controller', async () => {
  const disk = { type: 'existing', sourcePath: '/images/a.qcow2', bus: 'scsi' };
  const dom = await definitionOf({ name: 'scsi', disk });
  assert.deepEqual([dom.devices.disk[0].target['@_dev'], dom.devices.disk[0].target['@_bus']], ['sda', 'scsi']);
  assert.deepEqual(dom.devices.controller.map((c) => c['@_model']), ['virtio-scsi']);
});

test('what is written into the new directory is told the MAC the first adapter gets', async () => {
  const told = [];
  const create = async (name, nics) => {
    await createVM({ name, disk: { type: 'none' }, nics }, { populateVMDir: async (_dir, { firstNicMac }) => { told.push(firstNicMac); } });
    return parseVMFromXML(defined).nics[0].mac;
  };
  const made = [await create('mac-given', [{ mac: '52:54:00:aa:00:01' }, {}]), await create('mac-made')];
  assert.deepEqual(told, made);
  assert.equal(made[0], '52:54:00:aa:00:01');
});

test('a VM joins the default bridge unless it names one, and is refused on a host with none', async () => {
  const sources = (dom) => dom.devices.interface.map((i) => i.source['@_bridge']);
  assert.deepEqual(sources(await definitionOf({ name: 'net-none' })), ['br0']);
  assert.deepEqual(sources(await definitionOf({ name: 'net-two', nics: [{ source: 'br7' }, { type: 'bridge' }] })), ['br7', 'br0']);
  defaultBridge = null;
  await assert.rejects(definitionOf({ name: 'net-refused' }), { code: 'NETWORK_BRIDGE_NONE' });
  assert.equal(existsSync(path.join(vmsPath, 'net-refused')), false);
});
