/**
 * Avahi-backed mDNS for Wisp (Linux), over one shared system-bus connection:
 * publishes `.local` names and services (EntryGroup), browses LAN services by
 * type (ServiceBrowser), and answers forwarder.js's name lookups
 * (docs/specs/CONTAINERS-NETWORK.md, Local DNS (mDNS)).
 *
 * `state` keeps what is wanted apart from what avahi holds for it, so everything
 * is published and browsed again when avahi comes back (NameOwnerChanged) or a
 * failed bus is reopened.
 *
 * All avahi calls are best-effort: a failure never breaks a VM or container
 * operation. Every call is bounded (`bounded`): a hung avahi-daemon answers
 * nothing, and an unbounded call would stall the workload's mDNS chain, and
 * every later operation queued behind it, for good. A registration that ran
 * into the bound is tried again (retryTimedOut).
 */
import dbus from 'dbus-next';

import { createAppError } from '../../appErrors.js';
import { sanitizeHostname, stripCidr } from '../hostname.js';
import { startForwarder, stopForwarder } from './forwarder.js';

const AVAHI_BUS_NAME = 'org.freedesktop.Avahi';
const AVAHI_SERVER_PATH = '/';
const AVAHI_SERVER_IFACE = 'org.freedesktop.Avahi.Server';
const AVAHI_GROUP_IFACE = 'org.freedesktop.Avahi.EntryGroup';
const AVAHI_BROWSER_IFACE = 'org.freedesktop.Avahi.ServiceBrowser';
const AVAHI_RESOLVER_IFACE = 'org.freedesktop.Avahi.ServiceResolver';
const AVAHI_IF_UNSPEC = -1;
const AVAHI_PROTO_UNSPEC = -1;
const AVAHI_PROTO_INET = 0;
const AVAHI_PROTO_INET6 = 1;
const AVAHI_FLAG_DEFAULT = 0;
// EntryGroup states (avahi-common/defs.h AvahiEntryGroupState)
const AVAHI_ENTRY_GROUP_REGISTERING = 1;
const AVAHI_ENTRY_GROUP_COLLISION = 3;
const AVAHI_ENTRY_GROUP_FAILURE = 4;
// Lookup-result bits on resolved/browsed records. Kept private — the browse
// surface normalizes them into `svc.isLocal` so callers never see wire flags.
const AVAHI_LOOKUP_RESULT_LOCAL = 8;
const AVAHI_LOOKUP_RESULT_OUR_OWN = 16;

/**
 * Bound on one avahi call. Avahi answers a local publishing call in a few
 * milliseconds; 5 s is three orders of magnitude of headroom, so a busy host
 * never trips it, while a hung daemon holds a workload's mDNS chain for 5 s
 * per failed operation (the register gives up at its first timed-out call,
 * then frees what it made) instead of forever.
 */
const AVAHI_CALL_TIMEOUT_MS = 5000;

/**
 * Settle with `promise`, or reject with an AVAHI_TIMEOUT error after
 * AVAHI_CALL_TIMEOUT_MS. The call itself stays queued at the daemon: a
 * caller that gives up on a group must still Free it, so a late Commit is
 * followed by its Free.
 */
function bounded(promise, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(createAppError('AVAHI_TIMEOUT', `avahi ${what} did not answer within ${AVAHI_CALL_TIMEOUT_MS} ms`));
    }, AVAHI_CALL_TIMEOUT_MS);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const state = {
  bus: null,
  server: null,
  /**
   * key -> { group: GroupHandle | null, timedOut, fill, logCtx, host, ip4, ip6, fqdn }
   * GroupHandle = { iface: EntryGroup proxy iface, path: its object path }
   * `fill` and `logCtx` are commitGroup's; `timedOut`: unpublished because a call
   * ran into its bound, so retryTimedOut tries it again.
   */
  entries: new Map(),
  /** serviceKey -> { group, timedOut, fill, logCtx, instanceName, type, port, txt, host } */
  services: new Map(),
  /**
   * group path -> { handle, fill, logCtx, groupState, republishing, republishAgain }
   * for every committed group not yet freed; `groupState` is the last
   * StateChanged value (REGISTERING from the moment Commit is sent).
   */
  groups: new Map(),
  /** type -> { type, path, starting, sightings, resolved, resolvers, subscribers } */
  browses: new Map(),
  /** browser object path -> browse record (signal dispatch index) */
  browsePaths: new Map(),
  /** resolver object path -> { record, name } (signal dispatch index) */
  resolverPaths: new Map(),
  /** path -> signals that arrived before the *New call resolved to that path */
  pendingBrowseSignals: new Map(),
  browseCreationsInFlight: 0,
  browseDispatchInstalled: false,
  watchInstalled: false,
  /**
   * avahi's current host FQDN (lowercase, e.g. "wisp.local" — or "wisp-2.local"
   * after a name conflict), null until first read. Kept across an avahi
   * restart and re-read when it returns.
   */
  hostFqdn: null,
  /** Bumped per refreshHostFqdn call — only the newest call may store its result. */
  hostFqdnSeq: 0,
  /** The start's logger, set by configure(). */
  logger: null,
  /** Between connect() and disconnect(): a failed bus is reopened only while open. */
  open: false,
};

/*
 * The system bus is reopened when it fails (dbus restarted): bounded
 * exponential backoff, one pending retry at a time — the same shape as
 * vmManager's libvirt reconnect. A reopen that installs the avahi watch ends
 * the loop; a new bus that fails sets it off again.
 */
const REOPEN_INITIAL_MS = 2000;
const REOPEN_MAX_MS = 30000;
let reopenDelayMs = REOPEN_INITIAL_MS;
let reopenTimer = null;

async function ensureBus() {
  if (state.bus) return state.bus;
  const bus = dbus.systemBus();
  state.bus = bus;
  /* Attached at creation: an 'error' with no listener would crash the process. */
  bus.on('error', (err) => onBusError(bus, err));
  /* dbus-next's bus forwards its connection's 'error' but not its 'end' (the
   * socket closed), so a bus whose daemon died would otherwise be noticed only
   * at our next write. `_connection` is private: without it, the 'error' path
   * remains. */
  bus._connection?.on?.('end', () => onBusError(bus, new Error('system bus connection closed')));
  // EntryGroup.StateChanged is addressed to the group's owner (avahi sets the
  // destination), so the bus delivers it without a match rule — routed here
  // by path rather than through a per-group proxy listener, whose match rule
  // would have to be removed on every Free.
  bus.on('message', (msg) => {
    if (msg.interface !== AVAHI_GROUP_IFACE || msg.member !== 'StateChanged') return;
    onGroupStateChanged(msg.path, Number(msg.body?.[0]), msg.body?.[1]);
  });
  return bus;
}

/**
 * Forget what avahi held for us: its groups, browsers and resolvers went with
 * it (or with the bus). The wanted entries, services and browses stay, so
 * reregisterAll() adds them back.
 */
function forgetAvahiState() {
  state.server = null;
  state.groups.clear();
  for (const wanted of [...state.entries.values(), ...state.services.values()]) {
    wanted.group = null;
    wanted.timedOut = false; // reregisterAll is what tries it again
  }
  for (const record of state.browses.values()) resetBrowseRecord(record);
  state.pendingBrowseSignals.clear();
}

/**
 * The current bus failed (dbus-next reports a dropped connection as an
 * 'error', at the latest on the next write): treat it as avahi gone, drop the
 * bus and reopen. Only the current bus drives a reopen: a bus already replaced
 * or closed by disconnect() is ignored.
 */
function onBusError(bus, err) {
  if (bus !== state.bus) return;
  state.logger?.warn?.({ err: err?.message || err }, '[mdns] system bus error; reopening it');
  state.bus = null;
  state.watchInstalled = false;
  state.browseDispatchInstalled = false;
  forgetAvahiState();
  try { bus.disconnect(); } catch { /* a bus that errored may refuse the disconnect: it is gone either way */ }
  scheduleReopen();
}

function scheduleReopen() {
  if (reopenTimer || !state.open) return;
  const delay = reopenDelayMs;
  reopenDelayMs = Math.min(reopenDelayMs * 2, REOPEN_MAX_MS);
  reopenTimer = setTimeout(() => {
    reopenTimer = null;
    reopenBus();
  }, delay);
}

function clearReopen() {
  if (reopenTimer) clearTimeout(reopenTimer);
  reopenTimer = null;
  reopenDelayMs = REOPEN_INITIAL_MS;
}

/** Open a new bus and watch avahi on it, then publish and browse everything again. */
async function reopenBus() {
  if (!(await installAvahiWatch())) {
    scheduleReopen();
    return;
  }
  clearReopen();
  state.logger?.info?.('[mdns] system bus reopened; re-registering entries');
  refreshHostFqdn();
  await reregisterAll().catch((err) => state.logger?.warn?.({ err: err?.message || err }, '[mdns] re-register failed'));
}

/** Watch avahi on the bus (opening it if needed). Resolves whether the watch is in place. */
async function installAvahiWatch() {
  if (state.watchInstalled) return true;
  try {
    const bus = await ensureBus();
    const dbusObj = await bounded(bus.getProxyObject('org.freedesktop.DBus', '/org/freedesktop/DBus'), 'bus introspection');
    const dbusIface = dbusObj.getInterface('org.freedesktop.DBus');
    // dbus-next auto-installs the match rule when we attach a listener on the proxy
    // iface (see proxy-interface.js _addMatch in dbus-next), so no explicit AddMatch
    // call is needed. We filter by name in the handler — system-bus NameOwnerChanged
    // churn is low.
    dbusIface.on('NameOwnerChanged', (name, oldOwner, newOwner) => {
      if (name !== AVAHI_BUS_NAME) return;
      if (oldOwner && !newOwner) {
        state.logger?.warn?.('[mdns] avahi-daemon went away; entries will be re-registered when it returns');
        forgetAvahiState();
      } else if (!oldOwner && newOwner) {
        state.logger?.info?.('[mdns] avahi-daemon appeared; re-registering entries');
        refreshHostFqdn();
        reregisterAll().catch((err) =>
          state.logger?.warn?.({ err: err?.message || err }, '[mdns] re-register failed'),
        );
      }
    });
    // Server.StateChanged is a broadcast signal, so the bus delivers it only
    // against a match rule. Installed raw (no Server proxy) so it is in place
    // even when avahi is absent at boot; the sender clause binds to whoever
    // owns the well-known name, across restarts. Avahi walks REGISTERING →
    // RUNNING whenever its host name changes — including the automatic
    // `<host>-2` rename on a LAN name conflict — so every transition re-reads
    // the name.
    await bounded(bus.call(new dbus.Message({
      destination: 'org.freedesktop.DBus',
      path: '/org/freedesktop/DBus',
      interface: 'org.freedesktop.DBus',
      member: 'AddMatch',
      signature: 's',
      body: [`type='signal',sender='${AVAHI_BUS_NAME}',path='${AVAHI_SERVER_PATH}',interface='${AVAHI_SERVER_IFACE}',member='StateChanged'`],
    })), 'AddMatch');
    bus.on('message', (msg) => {
      if (msg.interface !== AVAHI_SERVER_IFACE || msg.member !== 'StateChanged') return;
      refreshHostFqdn();
    });
    // The bus failed meanwhile: its watch is gone with it (onBusError reopens).
    if (bus !== state.bus) return false;
    state.watchInstalled = true;
    return true;
  } catch (err) {
    state.logger?.warn?.({ err: err?.message || err }, '[mdns] failed to install avahi watch');
    return false;
  }
}

async function openServer() {
  if (state.server) return state.server;
  const bus = await ensureBus();
  const obj = await bounded(bus.getProxyObject(AVAHI_BUS_NAME, AVAHI_SERVER_PATH), 'server introspection');
  state.server = obj.getInterface(AVAHI_SERVER_IFACE);
  return state.server;
}

/** openServer for the callers that do without avahi: null when it is not reachable. */
async function ensureServer() {
  try {
    return await openServer();
  } catch (err) {
    state.logger?.warn?.({ err: err?.message || err }, '[mdns] avahi server not reachable; its callers do nothing until it is');
    return null;
  }
}

/**
 * Re-read avahi's host FQDN into state.hostFqdn. Fire-and-forget; never
 * rejects. On failure (avahi absent or mid-restart) the previous name is
 * kept — the next StateChanged / NameOwnerChanged triggers another read.
 */
async function refreshHostFqdn() {
  const seq = ++state.hostFqdnSeq;
  try {
    const server = await ensureServer();
    if (!server) return;
    const raw = await bounded(server.GetHostNameFqdn(), 'GetHostNameFqdn');
    const fqdn = String(raw || '').toLowerCase().replace(/\.$/, '') || null;
    if (seq !== state.hostFqdnSeq) return; // a newer read is in flight
    if (fqdn && fqdn !== state.hostFqdn) {
      state.logger?.info?.({ hostFqdn: fqdn, previous: state.hostFqdn }, '[mdns] avahi host name');
      state.hostFqdn = fqdn;
    }
  } catch (err) {
    state.logger?.warn?.({ err: err?.message || err }, '[mdns] GetHostNameFqdn failed; keeping last known host name');
  }
}

/** @returns {Promise<GroupHandle>} */
async function createGroup() {
  const server = await openServer();
  const pending = server.EntryGroupNew();
  let path;
  try {
    path = await bounded(pending, 'EntryGroupNew');
  } catch (err) {
    // A late answer still creates the group: free it when its path arrives.
    if (err.code === 'AVAHI_TIMEOUT') {
      pending.then((latePath) => freeAvahiPath(latePath, AVAHI_GROUP_IFACE), () => { /* the call failed late: nothing was created, so nothing to free */ });
    }
    throw err;
  }
  try {
    const obj = await bounded(state.bus.getProxyObject(AVAHI_BUS_NAME, path), 'entry group introspection');
    return { iface: obj.getInterface(AVAHI_GROUP_IFACE), path };
  } catch (err) {
    await freeAvahiPath(path, AVAHI_GROUP_IFACE); // made but never filled: drop it
    throw err;
  }
}

/**
 * Fill and commit an entry group and track its state (StateChanged) until it
 * is freed.
 *
 * Why the state is tracked: avahi 0.8 leaks a group's probe counter when an
 * interface the group is still probing on goes away (`remove_announcer` never
 * decrements `n_probing`; fixed upstream in avahi commit cb15988, not in any
 * release Ubuntu ships). The group then sits in REGISTERING for ever, its
 * records neither announced nor answered, and avahi emits no further signal:
 * republishProbingGroups() commits it again.
 *
 * @param {GroupHandle} handle
 * @param {(iface: object) => Promise<void>} fill adds the group's records
 * @param {object} logCtx identifies the records in logs
 */
async function commitGroup(handle, fill, logCtx) {
  try {
    await fill(handle.iface);
    const record = {
      handle, fill, logCtx,
      // Set before Commit is sent: a removal landing while the Commit is in
      // flight must already find this group probing.
      groupState: AVAHI_ENTRY_GROUP_REGISTERING,
      republishing: false,
      republishAgain: false,
    };
    state.groups.set(handle.path, record);
    await bounded(handle.iface.Commit(), 'Commit');
  } catch (err) {
    await freeGroup(handle); // never published; the caller records the failure
    throw err;
  }
}

/**
 * Publish `record`, the wanted address or service under `key` in `wanted`
 * (state.entries or state.services). Resolves whether it is published.
 *
 * The record is in its map from the start, without a group until its commit
 * lands: a bus that fails meanwhile leaves it there for the reopen's
 * reregisterAll, which replaces it. A publish whose record was replaced or
 * removed before it landed frees its own group.
 */
async function publish(wanted, key, record) {
  try {
    const group = await createGroup();
    await commitGroup(group, record.fill, record.logCtx);
    if (wanted.get(key) !== record) {
      await freeGroup(group);
      return false;
    }
    record.group = group;
    if (record.timedOut) state.logger?.info?.(record.logCtx, '[mdns] registration that timed out is published');
    record.timedOut = false;
    return true;
  } catch (err) {
    if (wanted.get(key) !== record) return false;
    // With no bus, its reopen registers everything again.
    if (err.code === 'AVAHI_TIMEOUT' && state.bus) {
      if (!record.timedOut) noteTimedOut(record, err);
      return false;
    }
    // Refused, or avahi is away: NameOwnerChanged registers it again.
    record.timedOut = false;
    state.logger?.warn?.({ ...record.logCtx, err: err?.message || err }, '[mdns] registration failed');
    return false;
  }
}

/** How often the registrations that ran into the call bound are tried again. */
const RETRY_TIMED_OUT_MS = 30_000;
let retryTimer = null;

function noteTimedOut(record, err) {
  record.timedOut = true;
  state.logger?.warn?.(
    { ...record.logCtx, err: err.message },
    `[mdns] registration timed out; trying it again every ${RETRY_TIMED_OUT_MS / 1000} s`,
  );
  scheduleRetry();
}

function scheduleRetry() {
  if (retryTimer || !state.open) return;
  retryTimer = setTimeout(async () => {
    await retryTimedOut();
    retryTimer = null;
    if (timedOutRegistrations().length > 0) scheduleRetry();
  }, RETRY_TIMED_OUT_MS);
  retryTimer.unref?.();
}

function timedOutRegistrations() {
  return [state.entries, state.services].flatMap((wanted) => (
    [...wanted].filter(([, record]) => record.timedOut).map(([key, record]) => ({ wanted, key, record }))
  ));
}

/**
 * One pass over them. It ends at the first that times out again: avahi still
 * answers nothing, and each further call would only queue up at it.
 */
async function retryTimedOut() {
  for (const { wanted, key, record } of timedOutRegistrations()) {
    if (wanted.get(key) !== record || !record.timedOut) continue; // withdrawn or replaced meanwhile
    await publish(wanted, key, record);
    if (record.timedOut) return;
  }
}

/**
 * Re-publish every entry group still probing, once Wisp has removed a network
 * interface (lib/mdnsProbeRecovery.js; docs/specs/CONTAINERS-NETWORK.md,
 * Publishing). avahi has dropped the interface by then: a group that was probing
 * on it is stuck (commitGroup), and one committed after the removal probes only
 * the interfaces that remain. Reset zeroes the leaked counter.
 *
 * @param {object} trigger what removed the interface, for the log line
 */
export function republishProbingGroups(trigger) {
  const probing = [...state.groups.values()].filter(
    (r) => r.groupState === AVAHI_ENTRY_GROUP_REGISTERING || r.republishing,
  );
  if (probing.length === 0) {
    state.logger?.debug?.({ trigger }, '[mdns] interface removed; no entry group probing');
    return;
  }
  state.logger?.info?.(
    { trigger, groups: probing.map((r) => r.logCtx) },
    '[mdns] interface removed while entry groups were probing; re-publishing them',
  );
  for (const record of probing) republishGroup(record);
}

async function republishGroup(record) {
  // A re-publish already in flight may have sent its Commit before this
  // removal — run once more after it instead of interleaving a second one.
  if (record.republishing) {
    record.republishAgain = true;
    return;
  }
  record.republishing = true;
  const { handle, fill, logCtx } = record;
  let committing = false;
  try {
    do {
      record.republishAgain = false;
      committing = false;
      await bounded(handle.iface.Reset(), 'Reset');
      await fill(handle.iface);
      if (state.groups.get(handle.path) !== record) return;
      record.groupState = AVAHI_ENTRY_GROUP_REGISTERING;
      committing = true;
      await bounded(handle.iface.Commit(), 'Commit');
    } while (record.republishAgain && state.groups.get(handle.path) === record);
  } catch (err) {
    // A Free racing the re-publish (deregistered, replaced, avahi gone) is
    // expected and leaves nothing to repair.
    if (state.groups.get(handle.path) !== record) return;
    state.logger?.warn?.({ ...logCtx, err: err?.message || err }, '[mdns] entry group re-publish failed');
    // A timed-out Commit leaves a filled group whose Commit is still queued at
    // the daemon: it publishes once avahi resumes, so keep it. A failed Reset or
    // fill left the group empty and uncommitted: drop it, and mark its owner
    // unpublished (group: null) so the next register recreates it, or the retry
    // when it was the call bound.
    if (committing) return;
    for (const owner of [...state.entries.values(), ...state.services.values()]) {
      if (owner.group !== handle) continue;
      owner.group = null;
      if (err.code === 'AVAHI_TIMEOUT') noteTimedOut(owner, err);
    }
    await freeGroup(handle);
  } finally {
    record.republishing = false;
  }
}

function onGroupStateChanged(path, groupState, error) {
  const record = state.groups.get(path);
  if (!record) return;
  record.groupState = groupState;
  if (groupState === AVAHI_ENTRY_GROUP_COLLISION || groupState === AVAHI_ENTRY_GROUP_FAILURE) {
    // Not recovered: Wisp renames nothing on a collision.
    state.logger?.warn?.({ ...record.logCtx, groupState, err: error }, '[mdns] entry group not published');
  }
}

/** Free a group and stop tracking it. Best effort — avahi may already be gone. */
async function freeGroup(handle) {
  if (!handle) return;
  state.groups.delete(handle.path);
  try { await bounded(handle.iface.Free(), 'Free'); } catch { /* best effort — avahi gone, or hung (the queued Free still runs) */ }
}

async function reregisterAll() {
  const storedAddresses = [];
  for (const [key, entry] of state.entries.entries()) {
    storedAddresses.push({ key, host: entry.host, ip4: entry.ip4, ip6: entry.ip6 });
  }
  state.entries.clear();
  for (const { key, host, ip4, ip6 } of storedAddresses) {
    await registerAddress(key, host, ip4, ip6);
  }
  const storedServices = [];
  for (const [serviceKey, svc] of state.services.entries()) {
    storedServices.push({
      serviceKey,
      instanceName: svc.instanceName,
      type: svc.type,
      port: svc.port,
      txt: svc.txt,
      host: svc.host,
    });
  }
  state.services.clear();
  for (const s of storedServices) {
    await registerService(s.serviceKey, s.instanceName, s.type, s.port, s.txt, s.host);
  }
  for (const record of state.browses.values()) {
    await startBrowse(record);
  }
}

/** Hand the module the start's logger (lib/managerBootstrap.js style: before connect). */
export function configure({ logger = null } = {}) {
  state.logger = logger;
}

/**
 * @param {{ hostInterface?: string|null }} [opts] `hostInterface` — the
 *   interface (the containers' bridge) whose addresses the forwarder answers
 *   the host's own `.local` name with. See forwarder.js.
 */
export async function connect({ hostInterface = null } = {}) {
  state.open = true;
  await ensureBus();
  await installAvahiWatch();
  await ensureServer();
  // Not awaited: a stalled avahi must not hold up boot. Until the first read
  // lands the host name takes the forwarder's avahi slow path.
  refreshHostFqdn();
  await startForwarder(state.logger, {
    lookups: { lookupLocalEntry, getHostFqdn, resolveLocalName, resolveLocalAddress },
    hostInterface,
  });
}

export async function disconnect() {
  state.open = false;
  clearReopen();
  clearTimeout(retryTimer);
  retryTimer = null;
  await stopForwarder();
  for (const entry of state.entries.values()) await freeGroup(entry.group);
  state.entries.clear();
  for (const svc of state.services.values()) await freeGroup(svc.group);
  state.services.clear();
  state.groups.clear();
  for (const record of state.browses.values()) {
    for (const name of [...record.resolvers.keys()]) {
      freeResolverForName(record, name);
    }
    const path = record.path;
    record.path = null;
    if (path) await freeBrowserPath(path);
  }
  state.browses.clear();
  state.browsePaths.clear();
  state.resolverPaths.clear();
  state.pendingBrowseSignals.clear();
  const bus = state.bus;
  /* Cleared first so onBusError ignores anything this bus emits while closing. */
  state.bus = null;
  if (bus) {
    try { bus.disconnect(); } catch { /* closing a bus that already failed may throw: it is closed either way */ }
  }
  state.server = null;
  state.hostFqdn = null;
  state.watchInstalled = false;
  state.browseDispatchInstalled = false;
}

export async function registerAddress(key, preferredName, ip4OrCidr, ip6OrCidr) {
  const host = sanitizeHostname(preferredName);
  const ip4 = stripCidr(ip4OrCidr) || null;
  const ip6 = stripCidr(ip6OrCidr) || null;
  if (!key || !host || (!ip4 && !ip6)) return null;

  const current = state.entries.get(key);
  if (current && current.group && current.host === host
      && current.ip4 === ip4 && current.ip6 === ip6) {
    return current.fqdn;
  }
  const fqdn = `${host}.local`;
  const record = {
    group: null, timedOut: false, host, ip4, ip6, fqdn,
    logCtx: { key, fqdn, ip4, ip6 },
    // One entry group carries both families: dual-stack resolvers query A and
    // AAAA together, and an unanswered family stalls them for its full local
    // timeout (~5s on macOS). Avahi has no negative-response support, so the
    // only cure is answering both queries with real records.
    fill: async (iface) => {
      for (const address of [ip4, ip6]) {
        if (!address) continue;
        await bounded(iface.AddAddress(
          AVAHI_IF_UNSPEC,
          AVAHI_PROTO_UNSPEC,
          AVAHI_FLAG_DEFAULT,
          fqdn,
          address,
        ), 'AddAddress');
      }
    },
  };
  state.entries.set(key, record);
  if (current) await freeGroup(current.group);
  return await publish(state.entries, key, record) ? fqdn : null;
}

export async function deregisterAddress(key) {
  const current = state.entries.get(key);
  if (!current) return;
  state.entries.delete(key);
  await freeGroup(current.group);
}

export function getRegisteredHostname(key) {
  return state.entries.get(key)?.fqdn || null;
}

function txtMapToAvahi(txt) {
  if (!txt || typeof txt !== 'object') return [];
  const out = [];
  for (const [k, v] of Object.entries(txt)) {
    if (!k) continue;
    out.push(Buffer.from(`${k}=${v == null ? '' : String(v)}`, 'utf8'));
  }
  return out;
}

/**
 * Publish an mDNS service (SRV+TXT) for a host already published via registerAddress.
 *
 * @param {string} serviceKey  unique key (we use `${containerName}#${port}`)
 * @param {string} instanceName  service instance name
 * @param {string} type  e.g. "_smb._tcp"
 * @param {number} port  1..65535
 * @param {object} txt  flat key/value map (values stringified)
 * @param {string} host  FQDN the SRV target points at, e.g. "mycontainer.local"
 * @returns {Promise<boolean>}  true on success, false on best-effort failure
 */
export async function registerService(serviceKey, instanceName, type, port, txt, host) {
  if (!serviceKey || !instanceName || !type || !host) return false;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;

  const txtPairs = txtMapToAvahi(txt);
  const current = state.services.get(serviceKey);
  const record = {
    group: null, timedOut: false, instanceName, type, port, txt, host,
    logCtx: { serviceKey, instanceName, type, port },
    fill: (iface) => bounded(iface.AddService(
      AVAHI_IF_UNSPEC,
      AVAHI_PROTO_UNSPEC,
      AVAHI_FLAG_DEFAULT,
      instanceName,
      type,
      '',          // domain — empty = .local
      host,        // SRV target host (must be a name avahi or another stack publishes)
      port,
      txtPairs,
    ), 'AddService'),
  };
  state.services.set(serviceKey, record);
  if (current) await freeGroup(current.group);
  return publish(state.services, serviceKey, record);
}

export async function deregisterService(serviceKey) {
  const current = state.services.get(serviceKey);
  if (!current) return;
  state.services.delete(serviceKey);
  await freeGroup(current.group);
}

/**
 * Deregister every service tied to a container — used by stop/kill/delete and the
 * localDns toggle so callers do not have to remember per-port keys.
 */
export async function deregisterServicesForContainer(containerName) {
  if (!containerName) return;
  const prefix = `${containerName}#`;
  // Snapshot the records, not just the keys: frees are awaited one by one, and a
  // registerService landing meanwhile (a restart re-registering) puts a new
  // record under the same key — that one is not ours to free.
  const matched = [...state.services.entries()].filter(([key]) => key.startsWith(prefix));
  for (const [key, record] of matched) {
    if (state.services.get(key) === record) state.services.delete(key);
    await freeGroup(record.group);
  }
}

/**
 * Decode avahi TXT records (array of `k=v` byte buffers) into a flat map.
 * Entries without `=` become { key: '' }.
 */
function txtMapFromAvahi(txtPairs) {
  const txt = {};
  for (const raw of txtPairs || []) {
    let s;
    try { s = Buffer.from(raw).toString('utf8'); } catch { continue; /* skip undecodable entry */ }
    if (!s) continue;
    const eq = s.indexOf('=');
    if (eq === -1) txt[s] = '';
    else txt[s.slice(0, eq)] = s.slice(eq + 1);
  }
  return txt;
}

/**
 * Free an avahi signal object (browser/resolver) by path with a raw method
 * call — no proxy introspection needed (the object may already be half-dead).
 */
async function freeAvahiPath(path, iface) {
  if (!path || !state.bus) return;
  try {
    await bounded(state.bus.call(new dbus.Message({
      destination: AVAHI_BUS_NAME,
      path,
      interface: iface,
      member: 'Free',
    })), 'Free');
  } catch { /* best effort — avahi may be gone, or hung (the queued Free still runs) */ }
}

async function freeBrowserPath(path) {
  state.browsePaths.delete(path);
  await freeAvahiPath(path, AVAHI_BROWSER_IFACE);
}

function freeResolverForName(record, name) {
  const path = record.resolvers.get(name);
  record.resolvers.delete(name);
  // Entries hold a reservation token (symbol) while ServiceResolverNew is in
  // flight — only real object paths (strings) exist on the bus to be freed.
  if (typeof path === 'string') {
    state.resolverPaths.delete(path);
    freeAvahiPath(path, AVAHI_RESOLVER_IFACE);
  }
}

/**
 * Drop a browser's runtime state (path registration, sightings, resolvers,
 * resolved services) and tell subscribers to start over. Used when avahi
 * goes away and on browser Failure signals.
 */
function resetBrowseRecord(record) {
  if (record.path) {
    state.browsePaths.delete(record.path);
    record.path = null;
  }
  for (const name of [...record.resolvers.keys()]) {
    freeResolverForName(record, name);
  }
  record.sightings.clear();
  record.resolved.clear();
  notifyBrowseSubscribers(record, 'onReset');
}

function invokeBrowseHandler(record, handlers, event, arg) {
  try {
    handlers[event]?.(arg);
  } catch (err) {
    state.logger?.warn?.({ err: err?.message || err, type: record.type }, '[mdns] browse subscriber threw');
  }
}

function notifyBrowseSubscribers(record, event, arg) {
  for (const handlers of record.subscribers) {
    invokeBrowseHandler(record, handlers, event, arg);
  }
}

/**
 * Raw bus-level dispatch for ServiceBrowser/ServiceResolver signals. Avahi
 * starts emitting signals immediately after the *New method returns —
 * possibly in the same parsed socket batch as the method reply, before our
 * promise handler learns the object path. The proxy/getInterface idiom would
 * lose those, so we listen to every inbound message (dbus-next emits
 * bus 'message' before internal routing) and route by path; signals for a
 * path we don't know yet are buffered while a creation is in flight.
 */
function installBrowseDispatch() {
  if (state.browseDispatchInstalled || !state.bus) return;
  state.bus.on('message', (msg) => {
    const isBrowser = msg.interface === AVAHI_BROWSER_IFACE;
    const isResolver = msg.interface === AVAHI_RESOLVER_IFACE;
    if (!isBrowser && !isResolver) return;
    if (isBrowser) {
      const record = state.browsePaths.get(msg.path);
      if (record) {
        dispatchBrowseSignal(record, msg);
        return;
      }
    } else {
      const entry = state.resolverPaths.get(msg.path);
      if (entry) {
        dispatchResolverSignal(entry, msg);
        return;
      }
    }
    if (state.browseCreationsInFlight > 0) {
      let queue = state.pendingBrowseSignals.get(msg.path);
      if (!queue) {
        queue = [];
        state.pendingBrowseSignals.set(msg.path, queue);
      }
      if (queue.length < 100) queue.push(msg);
    }
  });
  state.browseDispatchInstalled = true;
}

function dispatchResolverSignal(entry, msg) {
  const body = msg.body || [];
  if (msg.member === 'Found') {
    onResolverFound(entry.record, entry.name, body);
  } else if (msg.member === 'Failure') {
    state.logger?.warn?.(
      { err: body[0], name: entry.name, type: entry.record.type },
      '[mdns] service resolver failed',
    );
    onResolverFailure(entry.record, entry.name, msg.path);
  }
}

/**
 * Persistent-resolver result. Avahi re-emits Found whenever the service's
 * records change (TXT/SRV/A updates), so onUp fires again with fresh data —
 * this is how a peer's advertised URL change propagates without re-announce
 * tricks or polling.
 */
function onResolverFound(record, name, body) {
  // [interface, protocol, name, type, domain, host, aprotocol, address, port, txt, flags]
  const flags = Number(body[10]) || 0;
  const svc = {
    name,
    type: record.type,
    host: String(body[5] || '').replace(/\.$/, ''),
    address: body[7] || null,
    port: Number(body[8]) || 0,
    txt: txtMapFromAvahi(body[9]),
    isLocal: (flags & (AVAHI_LOOKUP_RESULT_LOCAL | AVAHI_LOOKUP_RESULT_OUR_OWN)) !== 0,
  };
  const prev = record.resolved.get(name);
  if (prev && JSON.stringify(prev) === JSON.stringify(svc)) return; // per-interface duplicate
  record.resolved.set(name, svc);
  notifyBrowseSubscribers(record, 'onUp', svc);
}

function onResolverFailure(record, name, path) {
  state.resolverPaths.delete(path);
  freeAvahiPath(path, AVAHI_RESOLVER_IFACE);
  // A later ItemNew sighting re-creates the resolver.
  if (record.resolvers.get(name) === path) record.resolvers.delete(name);
  if (record.resolved.delete(name)) notifyBrowseSubscribers(record, 'onDown', name);
}

function dispatchBrowseSignal(record, msg) {
  const body = msg.body || [];
  if (msg.member === 'ItemNew') {
    // (interface, protocol, name, type, domain, flags)
    onBrowseItemNew(record, body[0], body[1], body[2], body[4]).catch((err) =>
      state.logger?.warn?.({ err: err?.message || err, type: record.type }, '[mdns] browse ItemNew failed'),
    );
  } else if (msg.member === 'ItemRemove') {
    onBrowseItemRemove(record, body[0], body[1], body[2]);
  } else if (msg.member === 'Failure') {
    state.logger?.warn?.({ err: body[0], type: record.type }, '[mdns] service browser failed; recreating');
    const failedPath = record.path;
    resetBrowseRecord(record);
    if (failedPath) freeBrowserPath(failedPath); // avahi objects count against a per-client cap
    startBrowse(record);
  }
  // AllForNow / CacheExhausted are irrelevant to a continuous browse
}

async function onBrowseItemNew(record, iface, proto, name, domain) {
  const pairKey = `${iface}/${proto}`;
  let pairs = record.sightings.get(name);
  if (!pairs) {
    pairs = new Set();
    record.sightings.set(name, pairs);
  }
  if (pairs.has(pairKey)) return;
  pairs.add(pairKey);

  // One PERSISTENT resolver per instance name (extra sightings on other
  // interfaces/protocols only feed the removal refcount). A persistent
  // ServiceResolver keeps emitting Found when the peer's records change —
  // one-shot ResolveService would freeze the first TXT forever, because a
  // same-name re-registration updates records in place without any
  // ItemRemove/ItemNew on remote browsers.
  if (record.resolvers.has(name)) return;
  // Reserve with a per-call token: overlapping create/remove/create cycles for
  // the same name (interface flap) must not let an older call adopt or clean
  // up a newer call's reservation — a null placeholder can't tell them apart.
  const token = Symbol('resolver-pending');
  record.resolvers.set(name, token);
  let path = null;
  let pending = null;
  try {
    const server = await ensureServer();
    if (!server) {
      if (record.resolvers.get(name) === token) record.resolvers.delete(name);
      return;
    }
    state.browseCreationsInFlight += 1;
    try {
      const creating = server.ServiceResolverNew(
        AVAHI_IF_UNSPEC, AVAHI_PROTO_UNSPEC, name, record.type, domain,
        AVAHI_PROTO_UNSPEC, AVAHI_FLAG_DEFAULT,
      );
      try {
        path = await bounded(creating, 'ServiceResolverNew');
      } catch (err) {
        // A late answer still creates the resolver: free it when its path arrives.
        if (err.code === 'AVAHI_TIMEOUT') {
          creating.then((latePath) => freeAvahiPath(latePath, AVAHI_RESOLVER_IFACE), () => { /* the call failed late: nothing was created, so nothing to free */ });
        }
        throw err;
      }
      if (record.resolvers.get(name) !== token) {
        // service vanished, record reset, or a newer call took over while
        // this one was in flight — this path is ours alone to free
        await freeAvahiPath(path, AVAHI_RESOLVER_IFACE);
        return;
      }
      record.resolvers.set(name, path);
      state.resolverPaths.set(path, { record, name });
      pending = state.pendingBrowseSignals.get(path) || null;
      if (pending) state.pendingBrowseSignals.delete(path);
    } finally {
      state.browseCreationsInFlight -= 1;
      if (state.browseCreationsInFlight === 0) state.pendingBrowseSignals.clear();
    }
  } catch (err) {
    if (record.resolvers.get(name) === token) record.resolvers.delete(name);
    // A later ItemNew sighting (another iface/proto or re-announce) retries.
    state.logger?.warn?.({ err: err?.message || err, name, type: record.type }, '[mdns] ServiceResolverNew failed');
    return;
  }
  // Drain outside the try so a throwing handler can't be mistaken for a
  // failed ServiceResolverNew call. Stop if a replayed Failure freed us.
  if (pending) {
    for (const msg of pending) {
      if (record.resolvers.get(name) !== path) break;
      dispatchResolverSignal({ record, name }, msg);
    }
  }
}

function onBrowseItemRemove(record, iface, proto, name) {
  const pairs = record.sightings.get(name);
  if (!pairs) return;
  pairs.delete(`${iface}/${proto}`);
  if (pairs.size > 0) return;
  record.sightings.delete(name);
  freeResolverForName(record, name);
  const hadResolved = record.resolved.delete(name);
  if (hadResolved) notifyBrowseSubscribers(record, 'onDown', name);
}

async function startBrowse(record) {
  if (record.path || record.starting) return;
  record.starting = true;
  let pending = null;
  try {
    const server = await ensureServer();
    if (!server) return; // record stays pathless; re-created when avahi appears
    installBrowseDispatch();
    state.browseCreationsInFlight += 1;
    try {
      const creating = server.ServiceBrowserNew(
        AVAHI_IF_UNSPEC, AVAHI_PROTO_UNSPEC, record.type, '', AVAHI_FLAG_DEFAULT,
      );
      let path;
      try {
        path = await bounded(creating, 'ServiceBrowserNew');
      } catch (err) {
        // A late answer still creates the browser: free it when its path arrives.
        if (err.code === 'AVAHI_TIMEOUT') {
          creating.then((latePath) => freeAvahiPath(latePath, AVAHI_BROWSER_IFACE), () => { /* the call failed late: nothing was created, so nothing to free */ });
        }
        throw err;
      }
      if (record.subscribers.size === 0) {
        // everyone unsubscribed while the call was in flight
        await freeBrowserPath(path);
        return;
      }
      record.path = path;
      state.browsePaths.set(path, record);
      pending = state.pendingBrowseSignals.get(path) || null;
      if (pending) state.pendingBrowseSignals.delete(path);
    } finally {
      state.browseCreationsInFlight -= 1;
      if (state.browseCreationsInFlight === 0) state.pendingBrowseSignals.clear();
    }
  } catch (err) {
    state.logger?.warn?.({ err: err?.message || err, type: record.type }, '[mdns] ServiceBrowserNew failed');
  } finally {
    record.starting = false;
  }
  // Replay buffered signals only after `starting` clears: a buffered Failure
  // resets the record and re-invokes startBrowse, which must not see itself
  // as still in flight. Stop if a replayed signal reset the record.
  if (pending) {
    for (const msg of pending) {
      if (!record.path) break;
      dispatchBrowseSignal(record, msg);
    }
  }
}

/**
 * Browse the LAN for services of `type` (e.g. "_wisp._tcp").
 *
 * handlers:
 *   onUp(svc)     service resolved — { name, type, host, address, port, txt, isLocal }
 *                 (isLocal: announced by this host or this connection — for
 *                 self-filtering). Fires AGAIN with fresh data whenever the
 *                 service's records change (persistent resolver per service).
 *   onDown(name)  service gone from every interface/protocol
 *   onReset()     browser lost (avahi restart/failure) — drop all known services
 *
 * Already-resolved services are replayed via onUp before this returns.
 * Returns an unsubscribe function; the underlying browser is freed when the
 * last subscriber leaves. Best-effort: on darwin or without avahi, no events.
 */
export function subscribeServiceBrowse(type, handlers) {
  if (!type || !handlers) return () => {};
  let record = state.browses.get(type);
  if (!record) {
    record = {
      type,
      path: null,
      starting: false,
      /** name -> Set<'iface/proto'> sightings (dedup + removal refcount) */
      sightings: new Map(),
      /** name -> resolved svc */
      resolved: new Map(),
      /** name -> persistent ServiceResolver path (null while creating) */
      resolvers: new Map(),
      subscribers: new Set(),
    };
    state.browses.set(type, record);
  }
  record.subscribers.add(handlers);
  for (const svc of record.resolved.values()) {
    invokeBrowseHandler(record, handlers, 'onUp', svc);
  }
  startBrowse(record);
  return () => {
    record.subscribers.delete(handlers);
    if (record.subscribers.size > 0) return;
    state.browses.delete(type);
    for (const name of [...record.resolvers.keys()]) {
      freeResolverForName(record, name);
    }
    const path = record.path;
    record.path = null;
    if (path) freeBrowserPath(path);
  };
}

/**
 * The addresses of a `.local` name this Wisp publishes, from memory: no DBus call
 * for a name we know we own. Either family may be null; null for any other name.
 *
 * @param {string} fqdn FQDN (trailing dot tolerated, case-insensitive).
 * @returns {{ip4: string|null, ip6: string|null} | null}
 */
export function lookupLocalEntry(fqdn) {
  const clean = String(fqdn || '').toLowerCase().replace(/\.$/, '');
  if (!clean) return null;
  for (const entry of state.entries.values()) {
    if (entry.fqdn === clean) {
      return { ip4: entry.ip4, ip6: entry.ip6 };
    }
  }
  return null;
}

/**
 * avahi's current host FQDN (lowercase, no trailing dot — e.g. "wisp.local",
 * or "wisp-2.local" after a conflict rename), or null when not yet known.
 * Synchronous: served from the cache refreshHostFqdn keeps current.
 */
export function getHostFqdn() {
  return state.hostFqdn;
}

/**
 * Resolve a `.local` name through avahi's DBus API; null on any failure. Asked
 * this way avahi returns its own published records too, which multicast's loop
 * prevention could hide from a caller on the same host.
 *
 * @param {string} name FQDN like "foo.local" (trailing dot tolerated).
 * @param {'inet'|'inet6'|'any'} family Preferred address family.
 * @returns {Promise<{address: string, family: 'inet'|'inet6'} | null>}
 */
export async function resolveLocalName(name, family = 'any') {
  const server = await ensureServer();
  if (!server) return null;
  const aproto =
    family === 'inet' ? AVAHI_PROTO_INET :
    family === 'inet6' ? AVAHI_PROTO_INET6 :
    AVAHI_PROTO_UNSPEC;
  const cleaned = String(name || '').replace(/\.$/, '');
  if (!cleaned) return null;
  try {
    const out = await bounded(server.ResolveHostName(
      AVAHI_IF_UNSPEC, AVAHI_PROTO_UNSPEC, cleaned, aproto, AVAHI_FLAG_DEFAULT,
    ), 'ResolveHostName');
    // [interface, protocol, name, aprotocol, address, flags]
    const aprotocol = out[3];
    const address = out[4];
    if (!address) return null;
    return { address, family: aprotocol === AVAHI_PROTO_INET6 ? 'inet6' : 'inet' };
  } catch {
    return null; // avahi refuses a name it cannot resolve: the caller's "not found"
  }
}

/**
 * Reverse-resolve an IP via avahi. Returns a hostname (e.g. "foo.local") or null.
 */
export async function resolveLocalAddress(ip) {
  const server = await ensureServer();
  if (!server) return null;
  try {
    const out = await bounded(server.ResolveAddress(
      AVAHI_IF_UNSPEC, AVAHI_PROTO_UNSPEC, ip, AVAHI_FLAG_DEFAULT,
    ), 'ResolveAddress');
    // [interface, protocol, aprotocol, address, name, flags]
    return out[4] || null;
  } catch {
    return null; // avahi refuses an address it cannot resolve: the caller's "not found"
  }
}
