import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { changedFields } from '../../hooks/editorValues.js';
import {
  expertForm, firmwareText, nicsForApi, profileText, sizeForm, sizeProblems, sizeSent, systemSummary, takesFirstBootSetup,
  toggledBootDevice, withPreset,
} from './vmForms.js';
import { PROFILE_NAMES, VM_PROFILES } from '../../../../backend/src/lib/vmProfiles.js';

const vm = {
  name: 'archy', vcpus: 2, memoryMiB: 4096, firmware: 'uefi', machineType: 'pc-q35-9.2', cpuMode: 'host-passthrough',
  videoModel: 'virtio', graphics: { type: 'vnc' }, bootOrder: ['hd', 'cdrom'], bootMenu: false, guestAgent: true,
  memBalloon: true, virtioRng: true, vtpm: false, nestedVirt: false, profile: 'linux', features: { hyperv: false },
};

test('the size form picks the preset the stored size matches, else custom', () => {
  assert.equal(sizeForm(vm).preset, 'medium');
  assert.equal(sizeForm({ vcpus: 3, memoryMiB: 4096 }).preset, 'custom');
  assert.equal(sizeForm({ vcpus: 1, memoryMiB: 1536 }).memoryGB, '1.5');
});

test('a preset sets cores and memory; Save sends the fields that changed, in MiB', () => {
  const form = sizeForm(vm);
  const large = withPreset(form, 'large');
  assert.deepEqual(changedFields(sizeSent(large), sizeSent(form)), { vcpus: 4, memoryMiB: 8192 });
  assert.deepEqual(changedFields(sizeSent({ ...form, preset: 'custom', memoryGB: '6' }), sizeSent(form)), { memoryMiB: 6144 });
  assert.deepEqual(changedFields(sizeSent(form), sizeSent(sizeForm(vm))), {});
});

test('a size the server refuses is a problem', () => {
  assert.ok(sizeProblems({ preset: 'custom', vcpus: '0', memoryGB: '2' }).vcpus);
  assert.ok(sizeProblems({ preset: 'custom', vcpus: '2.5', memoryGB: '2' }).vcpus);
  assert.ok(sizeProblems({ preset: 'custom', vcpus: '2', memoryGB: '' }).memoryGB);
  assert.ok(sizeProblems({ preset: 'custom', vcpus: '2', memoryGB: '0.1' }).memoryGB);
  assert.deepEqual(sizeProblems(sizeForm(vm)), {});
});

test('expert settings: firmware, machine and CPU model are never sent; one change sends that alone', () => {
  const form = expertForm(vm);
  for (const fixed of ['firmware', 'machineType', 'cpuMode']) assert.equal(fixed in form, false, fixed);
  assert.equal(firmwareText(vm), 'UEFI');
  assert.equal(form.osType, 'Linux');
  assert.deepEqual(changedFields({ ...form, videoDriver: 'qxl' }, form), { videoDriver: 'qxl' });
  assert.deepEqual(changedFields({ ...form, osType: 'Windows' }, form), { osType: 'Windows' });
});

test('the boot order keeps one device and adds at the end', () => {
  assert.deepEqual(toggledBootDevice(['hd'], 'hd'), ['hd']);
  assert.deepEqual(toggledBootDevice(['hd'], 'network'), ['hd', 'network']);
  assert.deepEqual(toggledBootDevice(['hd', 'cdrom'], 'hd'), ['cdrom']);
});

test('the System line says what the settings are', () => {
  assert.equal(systemSummary(vm), 'UEFI, VirtIO video, guest agent');
  assert.equal(
    systemSummary({ ...vm, firmware: 'uefi-secure', vtpm: true, features: { hyperv: true }, guestAgent: false }),
    'UEFI with Secure Boot, VirtIO video, TPM, Windows tuning',
  );
});

test('the System line names a machine and a CPU model other than Wisp makes, and no others', () => {
  const line = (hardware) => systemSummary({ ...vm, guestAgent: false, ...hardware });
  assert.equal(line({ machineType: 'pc-i440fx-10.2' }), 'UEFI, pc-i440fx-10.2 machine, VirtIO video');
  assert.equal(line({ cpuMode: 'host-model' }), 'UEFI, host-model CPU, VirtIO video');
  assert.equal(line({ cpuMode: 'custom', cpuModel: 'Skylake-Client' }), 'UEFI, Skylake-Client CPU, VirtIO video');
  assert.equal(line({ cpuMode: null, cpuModel: null }), 'UEFI, default CPU, VirtIO video');
});

test('an adapter read back with no bridge, model or MAC is sent with strings', () => {
  const fixture = JSON.parse(readFileSync(new URL('../../../../backend/src/routes/fixtures/responses/hand-vm-detail-sparse.json', import.meta.url)));
  const [nic] = fixture.body.nics;
  assert.equal(nic.source, null);
  assert.deepEqual(nicsForApi([nic]), [{ type: 'bridge', mac: '52:54:00:00:00:02', source: '', model: 'virtio' }]);
  assert.deepEqual(nicsForApi([{ mac: null, model: null, source: 'br0' }]), [{ type: 'bridge', mac: '', source: 'br0', model: 'virtio' }]);
  for (const sent of nicsForApi([{}, nic])) for (const v of Object.values(sent)) assert.equal(typeof v, 'string');
});

test('the page knows every profile the server makes, and shows first boot setup where the server takes one', () => {
  for (const profile of PROFILE_NAMES) {
    assert.notEqual(profileText(profile), 'Unknown', profile);
    assert.equal(takesFirstBootSetup(profile), VM_PROFILES[profile].firstBootSetup, profile);
  }
  assert.deepEqual([profileText(null), takesFirstBootSetup(null)], ['Unknown', false]);
});
