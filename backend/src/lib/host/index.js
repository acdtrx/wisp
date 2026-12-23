/**
 * Host introspection module facade — hardware/GPU enumeration, power control,
 * USB monitor, /proc stats, reboot-required signal, OS updates, and
 * disk SMART summaries. Linux uses sysfs/proc plus a few sudo helpers
 * (wisp-dmidecode, wisp-power, wisp-os-update, wisp-smartctl); macOS is
 * dev-only stubs (system_profiler for hardware, /proc absent so stats are
 * synthesized from os module).
 */
import { platform } from 'node:os';

import { setHostLogger } from './hostLog.js';
import { createHostStatsSampler } from './hostStatsSampler.js';

const isLinux = platform() === 'linux';

const hardwareImpl = await import(
  isLinux ? './linux/hostHardware.js' : './darwin/hostHardware.js',
);
const gpusImpl = await import(
  isLinux ? './linux/hostGpus.js' : './darwin/hostGpus.js',
);
const powerImpl = await import(
  isLinux ? './linux/hostPower.js' : './darwin/hostPower.js',
);
const usbImpl = await import(
  isLinux ? './linux/usbMonitor.js' : './darwin/usbMonitor.js',
);
const statsImpl = await import(
  isLinux ? './linux/procStats.js' : './darwin/procStats.js',
);
const rebootImpl = await import(
  isLinux ? './linux/rebootRequired.js' : './darwin/rebootRequired.js',
);
const updatesImpl = await import(
  isLinux ? './linux/osUpdates.js' : './darwin/osUpdates.js',
);
const smartImpl = await import(
  isLinux ? './linux/smart.js' : './darwin/smart.js',
);
const softwareImpl = isLinux ? null : await import('./darwin/systemProfilerSoftware.js');

/** Boot wiring: the logger the host code logs the failures it carries on from to. */
export function configure({ logger }) {
  setHostLogger(logger);
}

// Hardware inventory
export const getHostHardwareInfo = hardwareImpl.getHostHardwareInfo;

// GPU enumeration
export const listHostGpus = gpusImpl.listHostGpus;

// Power control
export const hostShutdown = powerImpl.hostShutdown;
export const hostReboot = powerImpl.hostReboot;

// USB monitor
export const start = usbImpl.start;
export const stop = usbImpl.stop;
export const getDevices = usbImpl.getDevices;
export const onChange = usbImpl.onChange;

// /proc stats: the events stream's sample, and a one-off measurement
const hostStats = createHostStatsSampler({
  readHostCounters: statsImpl.readHostCounters,
  hostStatsSince: statsImpl.hostStatsSince,
});
export const sampleHostStats = hostStats.sampleHostStats;
export const measureHostStats = hostStats.measureHostStats;

// Reboot-required signal
export const getRebootSignal = rebootImpl.getRebootSignal;

// OS updates
export const supportsOsUpdateChecks = updatesImpl.supportsOsUpdateChecks;
export const getPendingUpdatesCount = updatesImpl.getPendingUpdatesCount;
export const getLastCheckedAt = updatesImpl.getLastCheckedAt;
export const isUpdateOperationInProgress = updatesImpl.isOperationInProgress;
export const isUpgradeInProgress = updatesImpl.isUpgradeInProgress;
export const getCachedPackages = updatesImpl.getCachedPackages;
export const checkForUpdates = updatesImpl.checkForUpdates;
export const performUpgrade = updatesImpl.performUpgrade;

// Disk SMART summaries
export const readDiskSmartSummary = smartImpl.readDiskSmartSummary;
export const readAllDiskSmartSummaries = smartImpl.readAllDiskSmartSummaries;

// Software overview from the platform's own profiler, where one exists (macOS dev:
// system_profiler); null on Linux, whose OS release and kernel come from getHostInfo.
export async function getProfilerSoftwareOverview() {
  return isLinux ? null : softwareImpl.getDarwinSoftwareFromProfiler();
}
