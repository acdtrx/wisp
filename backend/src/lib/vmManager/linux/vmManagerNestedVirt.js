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

const hasHostCpu = (cpu) => cpu?.['@_mode'] === 'host-passthrough';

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
 * Keep the setting of a definition that names it as the other maker's feature, as one
 * from another host does, by naming it as this host's (mutates dom). Returns whether the
 * definition changed.
 */
export function translateNestedVirt(dom, hostFeature) {
  const lines = virtLines(dom.cpu);
  const others = lines.filter((f) => f['@_name'] !== hostFeature);
  if (others.some(gives)) {
    writeNestedVirt(dom, true, hostFeature);
    return true;
  }
  if (others.length && others.length === lines.length && hasHostCpu(dom.cpu)) {
    writeNestedVirt(dom, false, hostFeature);
    return true;
  }
  return false;
}

/**
 * Turn the setting off in a definition whose guest has the host's CPU and that says
 * nothing of it (mutates dom). Returns whether the definition changed.
 */
export function disableUnsaidNestedVirt(dom, hostFeature) {
  if (virtLines(dom.cpu).length || !hasHostCpu(dom.cpu)) return false;
  writeNestedVirt(dom, false, hostFeature);
  return true;
}
