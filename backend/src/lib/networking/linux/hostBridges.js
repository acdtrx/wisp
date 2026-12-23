/**
 * Linux host network introspection: bridge enumeration from /sys/class/net,
 * the default bridge of new workloads from /proc/net/route, and container
 * IPv4/IPv6 CIDR readout from /proc/<pid>/net/{fib_trie,if_inet6}.
 */
import { access, readdir, readFile } from 'node:fs/promises';

import { isVlanLikeBridgeName } from '../bridgeNaming.js';

// /proc/net/route flags: RTF_UP, and RTF_REJECT (an unreachable default routes nothing).
const RTF_UP = 0x1;
const RTF_REJECT = 0x200;

/**
 * The interface of the IPv4 default route in /proc/net/route text, the lowest
 * metric's when there are several, or null when there is none. Columns: `Iface
 * Destination Gateway Flags RefCnt Use Metric Mask …`, the addresses and flags hex.
 */
export function defaultRouteInterfaceFromText(text) {
  let best = null;
  for (const line of text.split('\n').slice(1)) {
    const [iface, destination, , flagsHex, , , metricText, mask] = line.trim().split(/\s+/);
    if (destination !== '00000000' || mask !== '00000000') continue;
    const flags = parseInt(flagsHex, 16);
    if (!(flags & RTF_UP) || flags & RTF_REJECT) continue;
    const metric = Number(metricText);
    if (!best || metric < best.metric) best = { iface, metric };
  }
  return best?.iface ?? null;
}

async function readDefaultRouteInterface() {
  let text;
  try {
    text = await readFile('/proc/net/route', 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null; // a kernel without IPv4 has no such route
    throw err;
  }
  return defaultRouteInterfaceFromText(text);
}

/**
 * The host's bridges with the default one first: the `override` when it is one of
 * them, else the bridge that holds the default route, else the first that is
 * neither VLAN-style (`isVlanLikeBridgeName`) nor, while there is another,
 * libvirt's `virbr*`. The others follow, `virbr*` last.
 */
export function bridgesDefaultFirst(bridges, { override, routeInterface }) {
  const isVirbr = (name) => name.startsWith('virbr');
  const sorted = [...bridges.filter((b) => !isVirbr(b)), ...bridges.filter(isVirbr)];
  const first = [override, routeInterface].find((name) => sorted.includes(name))
    ?? sorted.find((b) => !isVlanLikeBridgeName(b))
    ?? sorted[0];
  return first === undefined ? [] : [first, ...sorted.filter((b) => b !== first)];
}

async function readHostBridges() {
  let entries;
  try {
    entries = await readdir('/sys/class/net');
  } catch {
    /* /sys/class/net unreadable (non-Linux layout or permissions) */
    return [];
  }
  const bridges = [];
  for (const name of entries) {
    try {
      await access(`/sys/class/net/${name}/bridge`);
      bridges.push(name);
    } catch { /* not a bridge */ }
  }
  return bridges;
}

/** Every bridge of the host, the default one first (getDefaultBridge). */
export async function listHostBridges() {
  return bridgesDefaultFirst(await readHostBridges(), {
    override: process.env.WISP_DEFAULT_BRIDGE?.trim(),
    routeInterface: await readDefaultRouteInterface(),
  });
}

/**
 * The bridge a new VM, container or runner attaches to when it names none, so
 * that they land on the same segment: WISP_DEFAULT_BRIDGE, or the one that
 * holds the host's default route (bridgesDefaultFirst); null when the host has
 * no bridge — setup gives every Wisp host one, so that is a host setup never
 * finished.
 */
export async function getDefaultBridge() {
  const [first] = await listHostBridges();
  return first ?? null;
}

/**
 * Startup check of WISP_DEFAULT_BRIDGE (CODING-RULES §4): the problem when it
 * names no host bridge, else null — so a mistyped override never leaves the
 * default to another bridge.
 */
export async function checkDefaultBridgeOverride() {
  const envBridge = process.env.WISP_DEFAULT_BRIDGE?.trim();
  if (!envBridge) return null;
  const bridges = await listHostBridges();
  return bridges.includes(envBridge)
    ? null
    : `WISP_DEFAULT_BRIDGE: no host bridge named "${envBridge}" (bridges: ${bridges.join(', ') || 'none'})`;
}

/** a.b.c.d as a 32-bit number. */
function ipv4ToNumber(ip) {
  return ip.split('.').reduce((n, part) => n * 256 + Number(part), 0);
}

/**
 * The first non-loopback, non-link-local local IPv4 address in `/proc/<pid>/net/fib_trie`
 * text, with the prefix length of the on-link route that holds it (`a.b.c.d/len`), or
 * null. In that text an address is a `|-- a.b.c.d` leaf followed by its route lines:
 * `/32 host LOCAL` for an address the namespace holds, `/24 link UNICAST` for the
 * on-link network it sits in (the leaf there is the network's address).
 */
export function ipv4CidrFromFibTrieText(text) {
  if (typeof text !== 'string') return null;
  const locals = [];
  const links = [];
  let leaf = null;
  for (const line of text.split('\n')) {
    const at = /\|--\s+(\d{1,3}(?:\.\d{1,3}){3})\s*$/.exec(line);
    if (at) {
      leaf = at[1];
      continue;
    }
    const route = /^\s*\/(\d{1,2})\s+(\w+)\s+(\w+)/.exec(line);
    if (!route || !leaf) continue;
    const [, len, scope, type] = route;
    if (len === '32' && scope === 'host' && type === 'LOCAL') locals.push(leaf);
    else if (scope === 'link' && type === 'UNICAST') links.push({ net: ipv4ToNumber(leaf), len: Number(len) });
  }
  for (const ip of locals) {
    if (ip === '0.0.0.0' || ip.startsWith('127.') || ip.startsWith('169.254.')) continue;
    const n = ipv4ToNumber(ip);
    const holder = links
      .filter(({ net, len }) => len > 0 && len < 32 && Math.floor(n / 2 ** (32 - len)) === Math.floor(net / 2 ** (32 - len)))
      .sort((a, b) => b.len - a.len)[0];
    return `${ip}/${holder ? holder.len : 32}`;
  }
  return null;
}

/**
 * The container's IPv4 CIDR from `/proc/<pid>/net/fib_trie` (ipv4CidrFromFibTrieText).
 * @param {number} pid - Host PID (container init from containerd Tasks.Get)
 * @returns {Promise<string|null>} e.g. `192.168.1.50/24`, or null when the process is
 *   gone or holds no such address
 */
export async function ipv4CidrFromProcFibTrie(pid) {
  if (pid == null || pid <= 0 || !Number.isFinite(pid)) return null;
  let text;
  try {
    text = await readFile(`/proc/${pid}/net/fib_trie`, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ESRCH') return null; // the process is gone
    throw err;
  }
  return ipv4CidrFromFibTrieText(text);
}

// IFA_F_* bits from the if_inet6 flags column that mark an address unusable
// or unstable: temporary (privacy), dadfailed, deprecated, tentative.
const IFA_F_UNUSABLE = 0x01 | 0x08 | 0x20 | 0x40;

/** 32-hex-digit /proc address → colon-grouped text (leading zeros stripped). */
function ifInet6HexToText(hex) {
  const groups = [];
  for (let i = 0; i < 32; i += 4) {
    groups.push(hex.slice(i, i + 4).replace(/^0{1,3}/, ''));
  }
  return groups.join(':');
}

/**
 * First usable global-scope IPv6 CIDR on `ifname` from /proc/<pid>/net/if_inet6
 * (kernel SLAAC lands there; nothing asks the CNI/DHCP layer for IPv6).
 * Line format: `<32-hex address> <ifindex> <prefixlen> <scope> <flags> <ifname>`,
 * numeric fields hex. GUA (2000::/3) preferred over ULA (fc00::/7); link-local
 * and tentative/deprecated/temporary/dadfailed addresses are skipped.
 *
 * @param {number} pid - Host PID (container init from containerd Tasks.Get)
 * @param {string} [ifname]
 * @returns {Promise<string|null>} e.g. `fdc0:b179:e4ea:4cbc:5054:ff:fe91:ad5f/64` or null
 */
export async function ipv6GlobalCidrFromProcIfInet6(pid, ifname = 'eth0') {
  if (pid == null || pid <= 0 || !Number.isFinite(pid)) return null;
  try {
    const text = await readFile(`/proc/${pid}/net/if_inet6`, 'utf8');
    let fallback = null;
    for (const line of text.split('\n')) {
      const m = line.trim().match(/^([0-9a-f]{32})\s+[0-9a-f]+\s+([0-9a-f]+)\s+([0-9a-f]+)\s+([0-9a-f]+)\s+(\S+)$/i);
      if (!m) continue;
      const [, hex, prefixHex, scopeHex, flagsHex, dev] = m;
      if (dev !== ifname) continue;
      if (parseInt(scopeHex, 16) !== 0) continue; // global scope only
      if (parseInt(flagsHex, 16) & IFA_F_UNUSABLE) continue;
      const cidr = `${ifInet6HexToText(hex.toLowerCase())}/${parseInt(prefixHex, 16)}`;
      const firstNibble = hex[0];
      if (firstNibble === '2' || firstNibble === '3') return cidr; // GUA wins
      if (!fallback) fallback = cidr; // ULA (or other global-scope)
    }
    return fallback;
  } catch {
    /* /proc unavailable, wrong pid, or if_inet6 format changed */
    return null;
  }
}
