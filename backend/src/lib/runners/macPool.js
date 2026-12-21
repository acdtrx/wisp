/**
 * The host's pool of MAC addresses for runs (docs/specs/RUNNERS.md, On the
 * network). Address *i* is derived from the host's machine id and *i* alone —
 * HMAC-SHA256(machine id, label + i) — so it is the same after a restart or
 * an update of Wisp, and another host's are others. Each is locally
 * administered and unicast, and never under `52:54:00`, the prefix of
 * container and VM addresses. A run takes the first index no run that is on
 * holds, so the pool is as large as the most runs ever on at once.
 *
 * A run's containerd id, netns and CNI name are `run-<the MAC's 12 hex>`: the
 * DHCP daemon keys a lease by the CNI name, so an address of the pool asks
 * for its lease under the same identity every time.
 */
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const LABEL = 'wisp-runner-mac:';
let machineIdPath = '/etc/machine-id';

/** The prefix of container and VM addresses, which the pool never uses. */
const VM_PREFIX = [0x52, 0x54, 0x00];

let machineIdPromise = null;

/** Read the machine id from another file (tests). */
export function setMachineIdPath(path) {
  machineIdPath = path;
  machineIdPromise = null;
}

/** The host's machine id, read once. */
export function readMachineId() {
  machineIdPromise ??= readFile(machineIdPath, 'utf8').then((text) => {
    const id = text.trim();
    if (!id) throw new Error(`${machineIdPath} is empty`);
    return id;
  }).catch((err) => {
    machineIdPromise = null;
    throw err;
  });
  return machineIdPromise;
}

const hex = (n) => n.toString(16).padStart(2, '0');

/**
 * The pool's address at `index` for the host `machineId`. A digest that
 * would fall under `52:54:00` is hashed again with a counter, so every index
 * has an address outside it.
 */
export function poolMac(machineId, index) {
  for (let salt = 0; ; salt++) {
    const h = createHmac('sha256', machineId).update(`${LABEL}${index}${salt ? `:${salt}` : ''}`).digest();
    const bytes = [(h[0] & 0xfc) | 0x02, h[1], h[2], h[3], h[4], h[5]];
    if (bytes[0] === VM_PREFIX[0] && bytes[1] === VM_PREFIX[1] && bytes[2] === VM_PREFIX[2]) continue;
    return bytes.map(hex).join(':');
  }
}

/** The containerd id, netns and CNI name of the run holding `mac`. */
export function taskIdForMac(mac) {
  return `run-${mac.replaceAll(':', '')}`;
}

/**
 * The pool's first address that is not in `taken` (the addresses of the runs
 * that are on, and any a start had to pass over).
 */
export function firstFreeMac(machineId, taken) {
  for (let i = 0; ; i++) {
    const mac = poolMac(machineId, i);
    if (!taken.has(mac)) return mac;
  }
}
