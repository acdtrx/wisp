/**
 * Which workloads use a host bridge (app-glue). Reads VM, container and runner
 * configs through their modules' facades, so the networking module — which
 * the managers themselves import — never has to import them back.
 */
import { listVMs, getVMConfig } from './vmManager/index.js';
import { listContainers, getContainerConfig } from './containerManager/index.js';
import { listRunnersOnBridge } from './runners/index.js';
import { createAppError, inUseCheckFailed } from './appErrors.js';

/** The VMs, containers and runners whose NIC or network is on `bridgeName`; a read that fails throws. */
async function findBridgeUsers(bridgeName) {
  const vmRefs = [];
  for (const vm of await listVMs()) {
    const config = await getVMConfig(vm.name);
    const nics = Array.isArray(config.nics) ? config.nics : [];
    if (nics.some((nic) => nic?.type === 'bridge' && nic?.source === bridgeName)) vmRefs.push(vm.name);
  }
  const containerRefs = [];
  for (const container of await listContainers()) {
    const config = await getContainerConfig(container.name);
    if (config?.network?.interface === bridgeName) containerRefs.push(container.name);
  }
  return { VMs: vmRefs, Containers: containerRefs, Runners: await listRunnersOnBridge(bridgeName) };
}

/**
 * Throw NETWORK_BRIDGE_IN_USE when any VM NIC, container network or runner is
 * on `bridgeName`, and refuse the delete when that cannot be read. Passed to
 * `planManagedNetworkBridgeDelete` as its in-use check.
 */
export async function assertBridgeNotInUse(bridgeName) {
  let users;
  try {
    users = await findBridgeUsers(bridgeName);
  } catch (err) {
    throw inUseCheckFailed(`bridge "${bridgeName}"`, err);
  }
  const detail = Object.entries(users)
    .filter(([, names]) => names.length > 0)
    .map(([kind, names]) => `${kind}: ${names.slice(0, 5).join(', ')}`)
    .join(' | ');
  if (detail === '') return;
  throw createAppError('NETWORK_BRIDGE_IN_USE', `Bridge "${bridgeName}" is in use and cannot be deleted`, detail);
}
