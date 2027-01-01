/**
 * Host info and host-level queries (firmware, the processor's virtualization feature). Bridge enumeration lives in
 * `lib/networking/`; USB enumeration lives in `lib/host/` and is consumed
 * directly by the route layer.
 */
import { existsSync } from 'node:fs';
import { hostname, release, uptime, networkInterfaces, cpus, totalmem } from 'node:os';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { connectionState, vmError } from './vmManagerConnection.js';
import { hostCpuMaker } from './vmManagerXml.js';

function getPrimaryAddress() {
  const ifaces = networkInterfaces();
  if (!ifaces) return null;
  const skipNames = ['lo'];
  for (const name of Object.keys(ifaces)) {
    if (skipNames.includes(name)) continue;
    const addrs = ifaces[name];
    if (!addrs) continue;
    for (const a of addrs) {
      // Skip link-local (169.254.0.0/16) — includes Wisp's own mDNS DNS
      // forwarder at 169.254.53.53, which is not the host's network address.
      if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) return a.address;
    }
  }
  return null;
}

/** Whether the host has KVM, without which no VM starts: setup's own test (its network-plan.sh, HOST_KVM). */
const canRunVms = () => existsSync('/dev/kvm');

export async function getHostInfo() {
  return {
    hostname: hostname(),
    nodeVersion: process.version,
    libvirtVersion: connectionState.versions?.libvirt ?? null,
    qemuVersion: connectionState.versions?.qemu ?? null,
    uptimeSeconds: uptime(),
    primaryAddress: getPrimaryAddress(),
    kernel: release(),
    canRunVms: canRunVms(),
  };
}

export function getHostHardware() {
  return {
    cores: cpus().length,
    totalMemoryBytes: totalmem(),
  };
}

/** The makers whose x86 processors have AMD's virtualization (`svm`); every other one has Intel's (`vmx`). */
const SVM_MAKERS = ['AMD', 'Hygon'];

/** The host processor's own virtualization feature, as a definition names it: `vmx` or `svm`. */
export async function getHostVirtFeature() {
  if (!connectionState.connectIface) throw vmError('NO_CONNECTION', 'Not connected to libvirt');
  let capabilities;
  try {
    capabilities = await connectionState.connectIface.GetCapabilities();
  } catch (err) {
    throw vmError('LIBVIRT_ERROR', 'Failed to read the host\'s processor from libvirt', err.message);
  }
  const maker = hostCpuMaker(capabilities);
  if (!maker) throw vmError('LIBVIRT_ERROR', 'libvirt does not name the maker of the host\'s processor');
  return SVM_MAKERS.includes(maker) ? 'svm' : 'vmx';
}

/** Where distros install UEFI firmware (OVMF/edk2 code and vars templates). */
export const FIRMWARE_SEARCH_PATHS = [
  '/usr/share/OVMF',
  '/usr/share/edk2/ovmf',
  '/usr/share/edk2/x64',
  '/usr/share/qemu/firmware',
];

export async function listHostFirmware() {
  const firmware = [];
  for (const dir of FIRMWARE_SEARCH_PATHS) {
    try {
      const entries = await readdir(dir);
      for (const entry of entries) {
        if (entry.endsWith('.fd') || entry.endsWith('.bin')) {
          firmware.push(join(dir, entry));
        }
      }
    } catch { /* directory doesn't exist */ }
  }
  return firmware;
}
