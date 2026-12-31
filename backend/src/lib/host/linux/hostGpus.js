/**
 * Host GPU enumeration for container passthrough.
 *
 * Reads `/dev/dri/renderD*` chardev nodes and pairs each with vendor/PCI/model
 * info from `/sys/class/drm/<name>/device/`. Only Intel and AMD are returned:
 * NVIDIA needs CDI / nvidia-container-toolkit, which Wisp does not set up, and
 * a container given one would fail at start.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';

import { isAbsent, logHostFailure } from '../hostLog.js';
import { lookupDeviceName } from './pciIds.js';

const VENDOR_INTEL = '0x8086';
const VENDOR_AMD = '0x1002';
const VENDOR_NVIDIA = '0x10de';

const VENDOR_NAMES = {
  [VENDOR_INTEL]: 'Intel',
  [VENDOR_AMD]: 'AMD',
  [VENDOR_NVIDIA]: 'NVIDIA',
};

/** An optional sysfs attribute, trimmed; null when absent (a failed read is logged). */
async function readTrim(path) {
  try {
    const buf = await readFile(path, 'utf8');
    return buf.trim();
  } catch (err) {
    if (!isAbsent(err)) logHostFailure(err, 'GPU attribute read failed', { path });
    return null;
  }
}

/** Parse `KEY=value` lines (sysfs `uevent` format). */
function parseUevent(text) {
  const out = {};
  if (!text) return out;
  for (const line of text.split('\n')) {
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    out[line.slice(0, eq)] = line.slice(eq + 1).trim();
  }
  return out;
}

/**
 * Enumerate render nodes under /dev/dri/renderD<N>.
 * Returns paths only — vendor/model resolution happens per-node.
 */
async function listRenderNodes() {
  let entries;
  try {
    entries = await readdir('/dev/dri');
  } catch (err) {
    if (!isAbsent(err)) logHostFailure(err, 'Listing /dev/dri failed');
    return [];
  }
  return entries
    .filter((n) => /^renderD\d+$/.test(n))
    .map((n) => `/dev/dri/${n}`)
    .sort();
}

/** The GPU behind a render node (`/dev/dri/renderD128`), or null when it is gone or names no vendor. */
async function describeRenderNode(devicePath) {
  const name = basename(devicePath);
  const sysBase = `/sys/class/drm/${name}/device`;

  const [vendorRaw, deviceRaw, ueventRaw, st] = await Promise.all([
    readTrim(`${sysBase}/vendor`),
    readTrim(`${sysBase}/device`),
    readTrim(`${sysBase}/uevent`),
    stat(devicePath).catch((err) => {
      if (!isAbsent(err)) logHostFailure(err, 'GPU render node stat failed', { path: devicePath });
      return null;
    }),
  ]);

  if (!st || !st.isCharacterDevice()) return null;
  if (!vendorRaw) return null;

  const vendor = vendorRaw.toLowerCase();
  const vendorName = VENDOR_NAMES[vendor] || `Unknown (${vendor})`;
  const uevent = parseUevent(ueventRaw);
  const pciSlot = uevent.PCI_SLOT_NAME || null;
  const model = vendorRaw && deviceRaw
    ? lookupDeviceName(vendorRaw, deviceRaw) || null
    : null;

  return { device: devicePath, vendor, vendorName, pciSlot, model };
}

/**
 * The GPUs a container can be given: `[{ device, vendor, vendorName, pciSlot,
 * model }]`, the last two null when unknown. Empty on a host with no `/dev/dri`.
 */
export async function listHostGpus() {
  const nodes = await listRenderNodes();
  const described = await Promise.all(nodes.map((p) => describeRenderNode(p)));
  return described.filter((g) => g
    && (g.vendor === VENDOR_INTEL || g.vendor === VENDOR_AMD));
}
