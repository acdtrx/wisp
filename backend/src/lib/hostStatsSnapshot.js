/**
 * The `stats` topic's payload: sampled for the events stream, which sends it
 * every 5 s, and measured once for `GET /api/host/stats` and the MCP
 * get_host_stats tool.
 */
import {
  sampleHostStats,
  measureHostStats,
  getPendingUpdatesCount,
  getLastCheckedAt,
  isUpdateOperationInProgress,
  getRebootSignal,
} from './host/index.js';
import { getRunningVMAllocations, getHostHardware, pingLibvirt } from './vmManager/index.js';
import { getRunningContainerCount } from './containerManager/index.js';
import { countRunsOn } from './runners/index.js';
import { getCachedStatus as getWispUpdateStatus } from './wispUpdate.js';
import { isCertificateFailed } from './hostCertificate.js';

/**
 * A figure read from a workload list, or null when the list could not be read:
 * the list's own topic carries its error, and the host's figures stand without it.
 */
async function fromList(read) {
  try {
    return await read();
  } catch {
    return null; // the list's own topic carries its error (above)
  }
}

/** The stream's payload: its rates since the stream's last sample, null on the first and after a pause in watching. */
export async function sampleHostStatsForStream() {
  return buildPayload(sampleHostStats());
}

/** A one-off reader's payload: its rates measured for it, over about 250 ms. */
export async function measureHostStatsOnce() {
  return buildPayload(await measureHostStats());
}

/** `value` to `digits` decimals; null, a figure there is none of, stays null. */
function rounded(value, digits) {
  return value == null ? null : Math.round(value * 10 ** digits) / 10 ** digits;
}

async function buildPayload(host) {
  const hardware = getHostHardware();
  // One cheap libvirt question per tick: a libvirtd gone away marks the VM list
  // stale, so the list read below (and the vms topic) reports it.
  await pingLibvirt();
  const vms = await fromList(getRunningVMAllocations);
  const runningContainers = await fromList(getRunningContainerCount);
  const runningRuns = countRunsOn();
  const reboot = await getRebootSignal();
  const certificateFailed = await isCertificateFailed();

  return {
    cpu: {
      allocated: vms ? vms.vcpus : null,
      total: hardware.cores,
      usagePercent: rounded(host.cpu.percent, 1),
      perCore: (host.cpu.perCore || []).map((p) => rounded(p, 1)),
    },
    cpuTemp: rounded(host.cpuTemp, 1),
    cpuTempThresholds: host.cpuTempThresholds
      ? {
        maxC: rounded(host.cpuTempThresholds.maxC, 1),
        critC: rounded(host.cpuTempThresholds.critC, 1),
      }
      : null,
    thermalZones: (host.thermalZones || []).map((zone) => ({
      type: zone.type,
      label: zone.label,
      tempC: rounded(zone.tempC, 1),
      maxC: rounded(zone.maxC, 1),
      critC: rounded(zone.critC, 1),
      pciAddress: zone.pciAddress ?? null,
    })),
    cpuPowerWatts: host.cpuPowerWatts,
    memory: {
      allocatedGB: vms ? Math.round((vms.memoryBytes / (1024 ** 3)) * 10) / 10 : null,
      totalGB: Math.round((hardware.totalMemoryBytes / (1024 ** 3)) * 10) / 10,
      usagePercent: Math.round(host.memory.percent * 10) / 10,
      usedBytes: host.memory.used ?? 0,
      buffersBytes: host.memory.buffersBytes ?? 0,
      cachedBytes: host.memory.cachedBytes ?? 0,
      swapTotalBytes: host.memory.swapTotalBytes ?? 0,
      swapUsedBytes: host.memory.swapUsedBytes ?? 0,
    },
    loadAvg: host.loadAvg,
    disk: {
      readMBs: rounded(host.disk.readMBs, 2),
      writeMBs: rounded(host.disk.writeMBs, 2),
    },
    net: {
      rxMBs: rounded(host.net.rxMBs, 2),
      txMBs: rounded(host.net.txMBs, 2),
    },
    runningVMs: vms ? vms.count : null,
    runningContainers,
    runningRuns,
    pendingUpdates: getPendingUpdatesCount(),
    updatesLastChecked: getLastCheckedAt(),
    updateOperationInProgress: isUpdateOperationInProgress(),
    rebootRequired: reboot.required,
    rebootReasons: reboot.reasons,
    certificateFailed,
    wispUpdate: (() => {
      const s = getWispUpdateStatus();
      return {
        current: s.current,
        latest: s.latest,
        available: s.available,
        lastChecked: s.lastChecked,
      };
    })(),
  };
}
