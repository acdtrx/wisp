/** The MAC a container gets when the operator sets none. */
import { randomBytes } from 'node:crypto';

import { readReadableContainers } from './containerManagerList.js';
import { normalizeContainerMac } from './containerManagerNetwork.js';

/** A random unicast, locally administered MAC (same idea as VM NICs) that no container's record holds. */
export async function generateContainerMac() {
  const taken = new Set((await readReadableContainers('MAC address draw')).map(({ config }) => normalizeContainerMac(config.network?.mac)));
  let mac;
  do {
    mac = `52:54:00:${randomBytes(3).toString('hex').match(/../g).join(':')}`;
  } while (taken.has(mac));
  return mac;
}
