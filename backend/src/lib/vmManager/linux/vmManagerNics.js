/**
 * The adapters a create or an edit asks for, as they are written.
 */
import { getDefaultBridge } from '../../networking/index.js';
import { vmError } from './vmManagerConnection.js';

/**
 * `nics` with what an adapter leaves out: VirtIO as its model, and the host's default
 * bridge as the source of a `bridge` adapter; NETWORK_BRIDGE_NONE when one needs the
 * bridge and the host has none.
 */
export async function nicsWithDefaults(nics) {
  const needsBridge = (nic) => (nic.type || 'bridge') === 'bridge' && !nic.source;
  const source = nics.some(needsBridge) ? await getDefaultBridge() : null;
  if (nics.some(needsBridge) && !source) {
    throw vmError('NETWORK_BRIDGE_NONE', 'This host has no bridge for the VM\'s network: run setup (scripts/linux/setup/common-steps.sh), which creates one');
  }
  return nics.map((nic) => ({ ...nic, model: nic.model || 'virtio', ...(needsBridge(nic) ? { source } : {}) }));
}
