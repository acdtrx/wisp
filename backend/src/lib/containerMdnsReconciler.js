/**
 * Publishes the `.local` names of running containers with Local DNS on
 * (docs/specs/CONTAINERS-NETWORK.md, Publishing): the glue between
 * containerManager and the mDNS module. It acts on containerManager's network
 * events; a Local DNS switch, a rename and a delete call `publishContainer` /
 * `unpublishContainer` themselves (lib/workloadFollowUps.js).
 *
 * Everything for one container runs on its promise chain, in arrival order:
 * each handler reads the config before it acts, so without the chain a
 * "running" still reading could register after a later "stopped" had found
 * nothing to deregister, and leave a stopped container published.
 */
import { subscribeContainerNetworkChange, getContainerConfig } from './containerManager/index.js';
import { deregisterAddress, registerAddress, sanitizeHostname } from './mdns/index.js';
import { log } from './log.js';

const registered = new Set();
/** name → tail of that container's operation chain */
const chains = new Map();

let unsubscribe = null;


/**
 * Run `op` after every earlier operation for `name` has settled. Resolves or
 * rejects with `op`'s own outcome; a failure never blocks later operations.
 */
function enqueue(name, op) {
  const prev = chains.get(name) || Promise.resolve();
  const run = prev.then(op);
  const tail = run.catch(() => { /* surfaced to this op's caller; the chain continues */ });
  chains.set(name, tail);
  tail.then(() => {
    if (chains.get(name) === tail) chains.delete(name);
  });
  return run;
}

async function readLocalDns(name) {
  try {
    const cfg = await getContainerConfig(name);
    return cfg?.localDns === true;
  } catch (err) {
    log().warn({ err: err?.message || err, container: name }, '[containerMdns] could not read the config: Local DNS taken as off');
    return false;
  }
}

async function onNetworkChange(name, snapshot) {
  if (snapshot === null) {
    if (registered.has(name)) {
      try { await deregisterAddress(name); }
      catch (err) { log().warn({ err: err?.message || err, container: name }, '[containerMdns] deregister on stop failed'); }
      registered.delete(name);
    }
    return;
  }

  const localDns = await readLocalDns(name);
  if (!localDns) {
    if (registered.has(name)) {
      try { await deregisterAddress(name); }
      catch (err) { log().warn({ err: err?.message || err, container: name }, '[containerMdns] deregister on toggle-off failed'); }
      registered.delete(name);
    }
    return;
  }

  if (!snapshot.ip && !snapshot.ip6) return; // no address yet; leave any prior entry alone
  try {
    await registerAddress(name, sanitizeHostname(name), snapshot.ip, snapshot.ip6);
    registered.add(name);
  } catch (err) {
    log().warn({ err: err?.message || err, container: name, ip: snapshot.ip, ip6: snapshot.ip6 }, '[containerMdns] register failed');
  }
}

export function startContainerMdnsReconciler() {
  if (unsubscribe) return; // already started
  unsubscribe = subscribeContainerNetworkChange((name, snapshot) => {
    enqueue(name, () => onNetworkChange(name, snapshot)).catch((err) => {
      log().warn({ err: err?.message || err, container: name }, '[containerMdns] handler threw');
    });
  });
}

export function stopContainerMdnsReconciler() {
  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
  registered.clear();
}

/**
 * Force a publish attempt for a single container (a localDns toggle on, or
 * after a rename). Publishes only a running
 * container with `localDns: true` — container.json keeps the last addresses
 * after a stop, so they alone don't mean the container is reachable there.
 * A no-op otherwise; the network-change event publishes it once it runs.
 */
export function publishContainer(name) {
  return enqueue(name, async () => {
    let config;
    try { config = await getContainerConfig(name); }
    catch (err) {
      log().warn({ err: err?.message || err, container: name }, '[containerMdns] could not read the config: name not published');
      return;
    }
    if (config?.localDns !== true || config.state !== 'running') return;
    const ip = config.network?.ip;
    const ip6 = config.network?.ip6;
    if (!ip && !ip6) return;
    await registerAddress(name, sanitizeHostname(name), ip, ip6);
    registered.add(name);
  });
}

/** Drop the container's mDNS entry: a localDns toggle off, a rename (old name), a delete. */
export function unpublishContainer(name) {
  return enqueue(name, async () => {
    await deregisterAddress(name);
    registered.delete(name);
  });
}
