/*
 * An edit (updateVMConfig) and the writers the state migrations call (setMissingVMProfile,
 * removeVMPref, setGraphicsListen) against a stand-in libvirt (the connection's Connect interface and
 * one domain's proxies, set where the manager looks them up): what they read, and what
 * they define back.
 */
import { beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';

/** The bridge the host gives by default. */
let defaultBridge;
/** What libvirt's capabilities say of the host's processor. */
let hostCpu;
mock.module(new URL('../../networking/index.js', import.meta.url).href, { exports: { getDefaultBridge: async () => defaultBridge } });

const { connectionState } = await import('./vmManagerConnection.js');
const { removeVMPref, setGraphicsListen, setMissingVMProfile, updateVMConfig } = await import('./vmManagerConfig.js');
const { parseDomainRaw, parseVMFromXML } = await import('./vmManagerXml.js');

const PATH = '/org/libvirt/QEMU/domain/_1';
const XML = `<domain type="kvm"><name>dubi</name><devices><graphics type="vnc" passwd="s3cret"/></devices></domain>`;
/** A domain each writer would change: no profile, a retired pref, a console on every address. */
const OLD_XML = '<domain type="kvm"><name>mi-o</name><metadata><wisp:prefs xmlns:wisp="https://wisp.local/app"><wisp:localDns>true</wisp:localDns></wisp:prefs></metadata><devices><graphics type="vnc" listen="0.0.0.0"/></devices></domain>';

let defined;
let xmlFlags;

function domain({ xml = XML } = {}) {
  defined = [];
  xmlFlags = [];
  connectionState.connectIface = {
    ListDomains: async () => [],
    DomainLookupByName: async () => PATH,
    DomainDefineXML: async (text) => { defined.push(text); },
    GetCapabilities: async () => `<capabilities><host><cpu><arch>x86_64</arch>${hostCpu}</cpu></host></capabilities>`,
  };
  connectionState.domainProxyCache.set(PATH, {
    iface: { GetState: async () => [5, 0], GetXMLDesc: async (flags) => { xmlFlags.push(flags); return xml; } },
    props: { Get: async (iface, prop) => (iface === 'org.libvirt.Domain' && prop === 'Persistent' ? true : null) },
  });
}

beforeEach(() => {
  connectionState.domainProxyCache.clear();
  defaultBridge = 'br0';
  hostCpu = '<vendor>Intel</vendor>';
});

test('a domain without a profile is defined back from its secure inactive XML, with the profile added', async () => {
  domain();
  assert.deepEqual(await setMissingVMProfile('dubi'), { changed: true, profile: 'linux' });
  assert.deepEqual(xmlFlags, [3]);
  assert.equal(defined.length, 1);
  assert.match(defined[0], /<wisp:profile>linux<\/wisp:profile>/);
  assert.match(defined[0], /passwd="s3cret"/);
});

test('a domain with a profile is not defined again', async () => {
  domain({
    xml: '<domain type="kvm"><name>gubi</name><metadata><wisp:prefs xmlns:wisp="https://wisp.local/app"><wisp:profile>other</wisp:profile></wisp:prefs></metadata></domain>',
  });
  assert.deepEqual(await setMissingVMProfile('gubi'), { changed: false, profile: 'other' });
  assert.deepEqual(defined, []);
});

test('a domain each writer would change is changed by each', async () => {
  domain({ xml: OLD_XML });
  assert.deepEqual(await removeVMPref('mi-o', 'localDns'), { changed: true });
  assert.deepEqual(await setGraphicsListen('mi-o', '127.0.0.1'), { changed: true, previous: ['0.0.0.0'] });
  assert.deepEqual(await setMissingVMProfile('mi-o'), { changed: true, profile: 'linux' });
  assert.equal(defined.length, 3);
});

/** The parsed definition an edit of a domain with `inner` in it writes. */
async function edited(inner, patch) {
  domain({ xml: `<domain type="kvm"><name>dubi</name><vcpu>2</vcpu>${inner}<devices><memballoon model="virtio"/></devices></domain>` });
  await updateVMConfig('dubi', patch);
  assert.equal(defined.length, 1);
  return parseDomainRaw(defined[0]).domain;
}

test('an edit of the cores or of nested virtualization keeps the machine and the CPU model', async () => {
  const os = '<os><type arch="x86_64" machine="pc-i440fx-10.2">hvm</type></os>';
  for (const cpu of [
    '<cpu mode="host-model" check="partial"><topology sockets="1" dies="1" cores="2" threads="1"/></cpu>',
    '<cpu mode="custom" match="exact" check="partial"><model fallback="forbid">Skylake-Client</model><cache mode="passthrough"/><feature policy="disable" name="hle"/></cpu>',
    '<cpu mode="host-passthrough" check="none" migratable="on"/>',
    '',
  ]) {
    const was = parseDomainRaw(`<domain>${cpu}</domain>`).domain.cpu || {};
    for (const patch of [{ vcpus: 4 }, { nestedVirt: true }, { nestedVirt: false }]) {
      const dom = await edited(os + cpu, patch);
      const { topology, feature = [], ...rest } = dom.cpu || {};
      const { topology: wasTopology, feature: wasFeature = [], ...wasRest } = was;
      assert.deepEqual(rest, wasRest);
      assert.equal(dom.os.type['@_machine'], 'pc-i440fx-10.2');
      assert.deepEqual(feature.filter((f) => f['@_name'] !== 'vmx'), wasFeature);
      const written = { true: ['require'], false: ['disable'] }[patch.nestedVirt] ?? [];
      assert.deepEqual(feature.filter((f) => f['@_name'] === 'vmx').map((f) => f['@_policy']), written);
      if (patch.vcpus) assert.deepEqual([dom.vcpu['#text'], topology['@_cores']], ['4', '4']);
      else assert.deepEqual(topology, wasTopology);
    }
  }
});

/** The `<feature>` lines of a definition, as `policy name`. */
const featureLines = (dom) => (dom.cpu?.feature ?? []).map((f) => `${f['@_policy']} ${f['@_name']}`);
const hostCpuWith = (...lines) => `<cpu mode="host-passthrough">${lines.map((l) => l.split(' ')).map(([policy, name]) => `<feature policy="${policy}" name="${name}"/>`).join('')}</cpu>`;

test('nested virtualization is written as the host maker\'s own feature, on and off', async () => {
  for (const [maker, name] of [['Intel', 'vmx'], ['AMD', 'svm'], ['Hygon', 'svm']]) {
    hostCpu = `<vendor>${maker}</vendor>`;
    assert.deepEqual(featureLines(await edited(hostCpuWith(), { nestedVirt: true })), [`require ${name}`]);
    assert.deepEqual(featureLines(await edited(hostCpuWith(), { nestedVirt: false })), [`disable ${name}`]);
  }
});

test('an edit of nested virtualization changes its line alone, in its place, and no other edit changes it', async () => {
  const on = hostCpuWith('disable hle', 'require vmx', 'disable rtm');
  const off = hostCpuWith('disable hle', 'disable vmx', 'disable rtm');
  assert.deepEqual(featureLines(await edited(on, { nestedVirt: false })), ['disable hle', 'disable vmx', 'disable rtm']);
  assert.deepEqual(featureLines(await edited(off, { nestedVirt: true })), ['disable hle', 'require vmx', 'disable rtm']);
  for (const [cpu, line] of [[on, 'require vmx'], [off, 'disable vmx']]) {
    assert.equal(featureLines(await edited(cpu, { vcpus: 4 }))[1], line);
    assert.equal(featureLines(await edited(cpu, { memoryMiB: 2048 }))[1], line);
  }
});

test('an edit of nested virtualization takes out a line that asks for the other maker\'s feature', async () => {
  assert.deepEqual(featureLines(await edited(hostCpuWith('require svm'), { nestedVirt: true })), ['require vmx']);
  assert.deepEqual(featureLines(await edited(hostCpuWith('require svm'), { nestedVirt: false })), ['disable vmx']);
});

test('an edit of nested virtualization is refused on a host whose processor\'s maker libvirt does not name', async () => {
  hostCpu = '';
  domain();
  await assert.rejects(updateVMConfig('dubi', { nestedVirt: true }), { code: 'CONFIG_ERROR', message: /does not name its processor's maker/ });
  assert.deepEqual(defined, []);
  await updateVMConfig('dubi', { vcpus: 4 });
  assert.equal(defined.length, 1);
});

test('the Windows tuning goes on and off and leaves the other features, the SMM of Secure Boot among them', async () => {
  const features = '<features><acpi/><smm state="on"/></features>';
  const on = await edited(features, { osType: 'Windows' });
  assert.deepEqual([on.features.smm['@_state'], on.features.hyperv.vapic['@_state'], on.clock['@_offset']], ['on', 'on', 'localtime']);
  const off = await edited('<features><acpi/><hyperv mode="custom"><vapic state="on"/></hyperv><smm state="on"/></features><clock offset="localtime"/>', { osType: 'Linux' });
  assert.deepEqual(Object.keys(off.features).sort(), ['acpi', 'smm']);
  assert.equal('clock' in off, false);
});

test('the Windows tuning changes the clock\'s offset and the Hyper-V timer, and leaves its other timers', async () => {
  const clock = '<clock offset="utc"><timer name="rtc" tickpolicy="catchup"/><timer name="hpet" present="no"/></clock>';
  const names = (dom) => [dom.clock.timer].flat().map((t) => t['@_name']);
  const on = await edited(clock, { osType: 'Windows' });
  assert.equal(on.clock['@_offset'], 'localtime');
  assert.deepEqual(names(on), ['rtc', 'hpet', 'hypervclock']);
  assert.equal(on.clock.timer[0]['@_tickpolicy'], 'catchup');

  const tuned = '<clock offset="localtime"><timer name="rtc" tickpolicy="catchup"/><timer name="hypervclock" present="yes"/></clock>';
  const off = await edited(tuned, { osType: 'Linux' });
  assert.equal(off.clock['@_offset'], 'utc');
  assert.deepEqual(names(off), ['rtc']);
});

test('an adapter saved without a model is VirtIO, and one that names a model keeps it', async () => {
  await edited('', { nics: [{ type: 'bridge', source: 'br0', mac: '52:54:00:00:00:01' }, { type: 'bridge', source: 'br0', mac: '52:54:00:00:00:02', model: 'e1000e' }] });
  assert.deepEqual(parseVMFromXML(defined[0]).nics.map((n) => n.model), ['virtio', 'e1000e']);
});

test('a bridge adapter saved without a source joins the default bridge, and is refused on a host with none', async () => {
  const nics = [{ type: 'bridge', source: '', mac: '52:54:00:00:00:01', model: 'virtio' }, { type: 'bridge', source: 'br7' }];
  await edited('', { nics });
  assert.deepEqual(parseVMFromXML(defined[0]).nics.map((n) => n.source), ['br0', 'br7']);
  defaultBridge = null;
  domain();
  await assert.rejects(updateVMConfig('dubi', { nics }), { code: 'NETWORK_BRIDGE_NONE' });
  assert.deepEqual(defined, []);
});
