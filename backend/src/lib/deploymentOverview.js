/**
 * The deployment aggregate: one join over settings, host identity, bridges,
 * containers, VMs and runners. `GET /api/overview` and the MCP
 * `get_deployment_overview` tool answer `buildDeploymentOverview()`; the Home
 * page's tiles (lib/homeTiles.js) read `gatherDeployment()`, for the app config
 * and the services the overview leaves out. One gather, so the two never
 * disagree about what runs (docs/specs/API-WORKSPACE.md, Home page).
 */
import { getSettings } from './settings.js';
import { getCurrentVersion } from './wispUpdate.js';
import { getHostInfo, listVMs, getGuestNetwork } from './vmManager/index.js';
import { listContainers, getContainerConfig, brokenContainerRow, isContainerRecordUnreadable } from './containerManager/index.js';
import { listHostBridges } from './networking/index.js';
import { getHeldCertificateSummary } from './hostCertificateStore.js';
import { listRunnersForOverview } from './runners/index.js';

/**
 * @typedef {object} DeploymentContainer
 * @property {object} summary — the `listContainers()` row (name, state, image, iconId, …)
 * @property {object | null} config — the full container config, null for a broken one
 */

/**
 * @typedef {object} DeploymentVM
 * @property {object} vm — the `listVMs()` row
 * @property {{ ip: string|null, hostname: string|null }} net — guest-agent
 *   network snapshot; all-null when the VM is stopped or the agent is silent.
 */

/**
 * A listed container with its config. Whether it is broken is this read's answer, not the
 * list's: its record may have broken since the list was read.
 * @returns {Promise<DeploymentContainer>}
 */
async function withConfig(summary) {
  try {
    return { summary, config: await getContainerConfig(summary.name) };
  } catch (err) {
    if (!isContainerRecordUnreadable(err)) throw err;
    return { summary: brokenContainerRow(summary.name, err), config: null };
  }
}

/**
 * Gather the whole deployment in one pass: all of it, or the error of the read
 * that failed.
 *
 * @returns {Promise<{
 *   settings: object,
 *   certificate: { domain: string, validUntil: string } | null,
 *   hostInfo: object,
 *   bridges: object[],
 *   containers: DeploymentContainer[],
 *   vms: DeploymentVM[],
 *   runners: object[],
 * }>}
 */
export async function gatherDeployment() {
  const [settings, hostInfo, bridges, containers, vms, certificate, runners] = await Promise.all([
    getSettings(),
    getHostInfo(),
    listHostBridges(),
    listContainers(),
    listVMs(),
    getHeldCertificateSummary(),
    listRunnersForOverview(),
  ]);

  const containerEntries = await Promise.all(containers.map(withConfig));

  const vmEntries = await Promise.all(vms.map(async (vm) => ({
    vm,
    net: vm.state === 'running' ? await getGuestNetwork(vm.name, { domainPath: vm.domainPath }) : { ip: null, hostname: null },
  })));

  return {
    settings,
    certificate,
    hostInfo,
    bridges,
    containers: containerEntries,
    vms: vmEntries,
    runners,
  };
}

/** A stored container address without its mask (`192.168.1.20/24` → `192.168.1.20`), or null. */
function bareAddress(ip) {
  return ip ? ip.split('/')[0] : null;
}

/**
 * Project the aggregate into the body of `GET /api/overview`, which the MCP
 * `get_deployment_overview` tool returns too. The field set is the route's
 * public contract (docs/specs/API-HOST.md), and its response schema lists it.
 */
export async function buildDeploymentOverview() {
  const deployment = await gatherDeployment();
  const { settings, hostInfo, bridges, certificate } = deployment;

  const containers = deployment.containers.map(({ summary, config }) => {
    // Nothing else is known of a broken one.
    if (!config) return { name: summary.name, state: summary.state, error: summary.error };
    // A stopped container's persisted address is only a DHCP lease
    // memory — the lease may have been reassigned to another workload
    // by now, so never present it as a current `ip`.
    const running = summary.state === 'running';
    const address = bareAddress(config.network?.ip);
    return {
      name: summary.name,
      state: summary.state,
      image: summary.image,
      updateAvailable: summary.updateAvailable === true,
      ip: running ? address : null,
      ...(running ? {} : { lastKnownIp: address }),
      bridge: config.network?.interface ?? null,
      mdnsName: config.localDns ? `${summary.name}.local` : null,
      app: config.metadata?.app ?? null,
      autostart: config.autostart === true,
      autoBackup: config.autoBackup === true,
      restartPolicy: config.restartPolicy ?? null,
    };
  });

  // No autostart on VMs here: listVMs() items don't carry it (only the full
  // getVMConfig does) — use get_vm for per-VM detail.
  const vms = deployment.vms.map(({ vm, net }) => ({
    name: vm.name,
    state: vm.state,
    vcpus: vm.vcpus,
    memoryMiB: vm.memoryMiB,
    profile: vm.profile ?? null,
    ip: net.ip ?? null,
    guestHostname: net.hostname ?? null,
  }));

  return {
    wispVersion: getCurrentVersion(),
    serverName: settings.serverName,
    host: {
      hostname: hostInfo.hostname,
      kernel: hostInfo.kernel,
      primaryAddress: hostInfo.primaryAddress ?? null,
      uptimeSeconds: hostInfo.uptimeSeconds,
      libvirtVersion: hostInfo.libvirtVersion ?? null,
      qemuVersion: hostInfo.qemuVersion ?? null,
    },
    bridges,
    sections: (settings.sections || []).map((s) => ({ id: s.id, name: s.name })),
    certificate,
    containers,
    vms,
    runners: deployment.runners,
  };
}
