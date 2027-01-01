/**
 * The adapters a create or an edit asks for, as they are written.
 */
import { getDefaultBridge } from '../../networking/index.js';
import { vmError } from './vmManagerConnection.js';

/**
 * `nics` with the host's default bridge as the source of each `bridge` adapter that names
 * none; NETWORK_BRIDGE_NONE when one needs it and the host has no bridge.
 */
export async function nicsWithBridge(nics) {
  const needsBridge = (nic) => (nic.type || 'bridge') === 'bridge' && !nic.source;
  if (!nics.some(needsBridge)) return nics;
  const source = await getDefaultBridge();
  if (!source) {
    throw vmError('NETWORK_BRIDGE_NONE', 'This host has no bridge for the VM\'s network: run setup (scripts/linux/setup/common-steps.sh), which creates one');
  }
  return nics.map((nic) => (needsBridge(nic) ? { ...nic, source } : nic));
}
