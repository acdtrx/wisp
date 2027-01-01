/**
 * Nested virtualization is written in a VM's definition either way, as the host
 * processor's own feature. An earlier release wrote nothing for off, which left the
 * feature to every guest with the host's CPU, and Intel's for on, on any host. Through
 * `vmManager.settleVMNestedVirt`, a VM with the host's CPU and no word of it gets it
 * disabled, as its page has shown, and one that requires the other maker's feature gets
 * the host's. A running guest has the change from its next stop and start, and its VM
 * gets no restart flag: nobody asked for a change.
 *
 * Backward-compatible: the previous release reads either line as the same setting.
 * Idempotent: a VM whose definition says it in the host's name is left alone.
 */
export const id = '0018-vm-nested-virtualization';
export const description = 'VM definitions: nested virtualization written as on or off, in the host processor\'s name';

export async function run(ctx) {
  const vms = await ctx.vmManager.listVMs();
  for (const vm of vms) {
    const { changed, nestedVirt, feature } = await ctx.vmManager.settleVMNestedVirt(vm.name);
    if (changed) ctx.recordChange(`${vm.name}: nested virtualization ${nestedVirt ? 'on' : 'off'} (${feature} ${nestedVirt ? 'required' : 'disabled'})`);
  }
}
