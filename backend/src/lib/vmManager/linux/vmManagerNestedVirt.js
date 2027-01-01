/**
 * Nested virtualization in a VM's definition: whether its guest can run VMs of its own.
 * It is a feature of the guest's processor, named by the host's maker (getHostVirtFeature,
 * vmManagerHost.js), and written either way: a guest with the host's CPU has it unless
 * the definition disables it (docs/specs/VM-MANAGEMENT.md, Conventions of the definition).
 */

/** The feature's name on each maker's processor: Intel's and AMD's. */
const VIRT_FEATURES = ['vmx', 'svm'];

const isVirtLine = (f) => VIRT_FEATURES.includes(f['@_name']);

/** What a `<cpu>` says of the feature, by either name. */
const virtLines = (cpu) => (cpu?.feature ?? []).filter(isVirtLine);

/** libvirt's other policies (`force`, `require` which is its default, `optional`) let the guest have it. */
const gives = (line) => !['disable', 'forbid'].includes(line['@_policy']);

/** The modes that take the host's processor, its virtualization included: whole, or as the model libvirt builds from it. */
const hasHostCpu = (cpu) => ['host-passthrough', 'host-model'].includes(cpu?.['@_mode']);

/** Whether a guest with this `<cpu>` has the feature. */
export function readNestedVirt(cpu) {
  const lines = virtLines(cpu);
  return lines.length ? lines.some(gives) : hasHostCpu(cpu);
}

/**
 * Turn the setting on or off in a parsed domain (mutates dom), as `hostFeature`. A line
 * that asks for the other maker's feature goes: this host cannot give it. One that
 * disables it stays, since a named CPU model can bring it.
 */
export function writeNestedVirt(dom, on, hostFeature) {
  const line = { '@_policy': on ? 'require' : 'disable', '@_name': hostFeature };
  const features = (dom.cpu?.feature ?? [])
    .filter((f) => f['@_name'] === hostFeature || !isVirtLine(f) || !gives(f));
  const at = features.findIndex((f) => f['@_name'] === hostFeature);
  if (at === -1) features.push(line);
  else features[at] = line;
  dom.cpu = { ...dom.cpu, feature: features };
}

/**
 * Bring a definition of an earlier release to this one (mutates dom). One that asks for
 * the other maker's feature asks for the host's. One with the host's CPU and no word of
 * the host's feature has it disabled: that release showed such a VM as off. Returns
 * whether the definition changed.
 */
export function settleNestedVirt(dom, hostFeature) {
  const lines = virtLines(dom.cpu);
  const asksForOther = lines.some((f) => f['@_name'] !== hostFeature && gives(f));
  const saysHosts = lines.some((f) => f['@_name'] === hostFeature);
  if (!asksForOther && (saysHosts || !hasHostCpu(dom.cpu))) return false;
  writeNestedVirt(dom, asksForOther, hostFeature);
  return true;
}
