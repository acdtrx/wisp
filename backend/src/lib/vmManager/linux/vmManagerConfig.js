/**
 * VM config update (Overview tab edits).
 * Uses fast-xml-parser parse/mutate/build instead of regex to avoid fragile XML handling.
 */
import { rmdir } from 'node:fs/promises';

import dbus from 'dbus-next';

import { validateVMName } from './vmManagerValidation.js';
import { getVMBasePath } from './vmManagerPaths.js';
import {
  connectionState, domainExists, getDomainState, getDomainXML, getDomainObjAndIface, hasSavedDefinition, vmError,
} from './vmManagerConnection.js';
import { wrapVmError } from '../vmManagerShared.js';
import {
  parseDomainRaw, setWispIcon, setWispPendingRestart, removeWispPref, domainDefinitionSignature,
  getWispProfile, setWispProfile, profileFromDefinition,
} from './vmManagerXml.js';
import { cpuTopology, createOwnVMDir, tuneForOs } from './vmManagerCreate.js';
import { getHostVirtFeature } from './vmManagerHost.js';
import { readNestedVirt, settleNestedVirt, writeNestedVirt } from './vmManagerNestedVirt.js';
import { nicsWithDefaults } from './vmManagerNics.js';
import { moveVmDirectory, rewriteDomainPaths } from './vmManagerRename.js';
import { refreshVMListCache, resolveVM } from './vmManagerList.js';
import { redefineVM } from './vmManagerDefine.js';
import { isShutOff } from './libvirtConstants.js';
import {
  nicElement, videoElement, graphicsElement, memballoonElement, guestAgentChannelElement, isGuestAgentChannel,
  tpmElement, rngElement,
} from './vmManagerDevices.js';

export async function renameVM(name, newName) {
  if (!connectionState.connectIface) throw vmError('NO_CONNECTION', 'Not connected to libvirt');
  const domPath = await resolveVM(name);
  if (newName === name) return { name };
  const state = await getDomainState(domPath);
  if (!isShutOff(state.code)) throw vmError('VM_MUST_BE_OFFLINE', `Stop VM "${name}" before renaming`);
  validateVMName(newName);
  if (await domainExists(newName)) throw vmError('VM_EXISTS', `VM "${newName}" already exists`);

  const oldDir = getVMBasePath(name);
  // Reserve the target name on disk: create its directory exclusively (an
  // existing path → 409 VM_DIR_EXISTS, atomically). A second rename to the same
  // name, or a create / restore-as-new racing this one, fails its own exclusive
  // mkdir instead of merging into this VM's files. The move below replaces the
  // reserved empty directory.
  const newDir = await createOwnVMDir(newName);
  // Drop the reservation when nothing moved into it (rmdir: never removes
  // files someone else put there).
  const releaseReservation = () => rmdir(newDir).catch((err) => {
    connectionState.logger?.warn?.({ err: err.message, dir: newDir }, '[vmManager] Failed to release a rename reservation');
  });
  const renameBack = async () => {
    try {
      const { iface } = await getDomainObjAndIface(domPath);
      await iface.Rename(name, 0);
    } catch (err) {
      connectionState.logger?.warn?.({ err: err.message, vm: newName }, '[vmManager] Failed to undo a libvirt rename');
    }
  };

  const { iface } = await getDomainObjAndIface(domPath);
  try {
    await iface.Rename(newName, 0);
  } catch (err) {
    await releaseReservation();
    throw vmError('LIBVIRT_ERROR', `Failed to rename VM "${name}"`, err.message);
  }

  let dirMoved;
  try {
    dirMoved = await moveVmDirectory(oldDir, newDir);
  } catch (moveErr) {
    await renameBack();
    await releaseReservation();
    throw moveErr;
  }
  // No directory to move (a VM with no files of its own): no directory under
  // the new name either.
  if (!dirMoved) {
    await releaseReservation();
  } else {
    try {
      await redefineVM(domPath, (dom) => rewriteDomainPaths(dom, oldDir, newDir) > 0);
    } catch (err) {
      try {
        await moveVmDirectory(newDir, oldDir);
      } catch (moveErr) {
        connectionState.logger?.warn?.({ err: moveErr.message, from: newDir, to: oldDir }, '[vmManager] Failed to move a VM directory back');
      }
      await renameBack();
      throw wrapVmError('LIBVIRT_ERROR', 'Failed to update domain XML after rename', err);
    }
  }
  refreshVMListCache();
  return { name: newName };
}

/**
 * Apply a partial configuration change to the VM's saved definition (every
 * field but its name, which renameVM changes). A VM that is on keeps running
 * what it started with: when the definition differs from it in anything but
 * Wisp's metadata, the restart-required flag is set in the same define.
 * Returns `{ ok, requiresRestart, name }`.
 */
export async function updateVMConfig(name, changes) {
  if (!connectionState.connectIface) throw vmError('NO_CONNECTION', 'Not connected to libvirt');
  const domPath = await resolveVM(name);
  const patch = { ...changes };
  if (patch.nics) patch.nics = await nicsWithDefaults(patch.nics);
  const hostVirtFeature = patch.nestedVirt == null ? null : await getHostVirtFeature();
  if (patch.nestedVirt != null && !hostVirtFeature) {
    throw vmError('CONFIG_ERROR', 'Nested virtualization cannot be changed on this host: libvirt does not name its processor\'s maker');
  }
  const state = await getDomainState(domPath);
  const isOn = !isShutOff(state.code);
  let requiresRestart = false;

  // The saved (inactive) definition is the baseline: on a VM that is on, the
  // live XML lacks earlier pending-restart edits, and defining from it would
  // revert them.
  await redefineVM(domPath, (dom, { parsed }) => {
    const baselineSignature = domainDefinitionSignature(parsed);
    applyConfigChanges(dom, patch, { hostVirtFeature });
    requiresRestart = isOn && domainDefinitionSignature(parsed) !== baselineSignature;
    if (requiresRestart) setWispPendingRestart(dom, new Date().toISOString());
  }, {
    defineError: (err) => vmError('LIBVIRT_ERROR', `Failed to update VM "${name}" configuration`, err.message),
  });
  /* The list carries the sizing, icon and the restart flag; libvirt's DEFINED
   * events are unreliable, so refresh it here as create and delete do. */
  refreshVMListCache();

  if (patch.autostart != null) {
    try {
      const { props } = await getDomainObjAndIface(domPath);
      await props.Set('org.libvirt.Domain', 'Autostart', new dbus.Variant('b', patch.autostart));
    } catch (err) {
      /* autostart is optional; domain XML update already succeeded */
      connectionState.logger?.warn?.({ err: err.message }, '[vmManager] Failed to set autostart');
    }
  }

  return { ok: true, requiresRestart, name };
}

/** Apply `patch` to the parsed `<domain>`. `hostVirtFeature` (getHostVirtFeature) is there when the patch has `nestedVirt`. */
function applyConfigChanges(dom, patch, { hostVirtFeature }) {
  if (patch.memoryMiB != null) {
    const kib = patch.memoryMiB * 1024;
    dom.memory = { '@_unit': 'KiB', '#text': String(kib) };
    if (dom.currentMemory) {
      dom.currentMemory = { '@_unit': 'KiB', '#text': String(kib) };
    }
  }

  // The `<cpu>` is edited, never rebuilt: its mode and model stay whatever they are.
  if (patch.vcpus != null) {
    dom.vcpu = { '@_placement': 'static', '#text': String(patch.vcpus) };
    dom.cpu = { ...dom.cpu, topology: cpuTopology(patch.vcpus) };
  }

  if (patch.nestedVirt != null) writeNestedVirt(dom, patch.nestedVirt, hostVirtFeature);

  if (patch.bootOrder != null && dom.os) {
    dom.os.boot = patch.bootOrder.map((dev) => ({ '@_dev': dev }));
  }

  if (patch.bootMenu != null && dom.os) {
    dom.os.bootmenu = { '@_enable': patch.bootMenu ? 'yes' : 'no' };
  }

  if (patch.osType != null) tuneForOs(dom, patch.osType);

  if (patch.nics != null && dom.devices) {
    dom.devices.interface = patch.nics.map((nic) => nicElement(nic));
  }

  if (patch.videoDriver != null && dom.devices) {
    dom.devices.video = [videoElement(patch.videoDriver)];
  }

  if (patch.graphicsType != null && dom.devices) {
    dom.devices.graphics = [graphicsElement(patch.graphicsType)];
  }

  if (patch.memBalloon != null && dom.devices) {
    dom.devices.memballoon = [memballoonElement(patch.memBalloon)];
  }

  if (patch.guestAgent != null && dom.devices) {
    const channels = (dom.devices.channel || []).filter((ch) => !isGuestAgentChannel(ch));
    if (patch.guestAgent) channels.push(guestAgentChannelElement());
    if (channels.length) dom.devices.channel = channels;
    else delete dom.devices.channel;
  }

  if (patch.vtpm != null && dom.devices) {
    if (patch.vtpm) dom.devices.tpm = [tpmElement()];
    else delete dom.devices.tpm;
  }

  if (patch.virtioRng != null && dom.devices) {
    if (patch.virtioRng) dom.devices.rng = [rngElement()];
    else delete dom.devices.rng;
  }

  if (patch.iconId !== undefined) setWispIcon(dom, patch.iconId || null);
}

/**
 * Remove one Wisp pref (`wisp:<key>`) from the VM's saved definition, leaving
 * the rest of the XML as libvirt returned it: for a state migration retiring
 * a pref. Metadata only, so a running VM needs no restart. Defines only when
 * the pref is there. Returns `{ changed }`.
 */
export async function removeVMPref(name, key) {
  if (!connectionState.connectIface) throw vmError('NO_CONNECTION', 'Not connected to libvirt');
  const domPath = await resolveVM(name);
  const changed = await redefineVM(domPath, (dom) => removeWispPref(dom, key), {
    defineError: (err) => vmError('LIBVIRT_ERROR', `Failed to remove the ${key} pref of VM "${name}"`, err.message),
  });
  return { changed };
}

/**
 * Give a VM defined before profiles the one its definition reads as
 * (`profileFromDefinition`), leaving the rest of the XML as libvirt returned it (read
 * with the secure flag, so a graphics password set outside Wisp survives): for a state
 * migration. Metadata only, so a running VM needs no restart. Defines only when the VM
 * has no profile. Returns `{ changed, profile }`, the profile stored or given.
 */
export async function setMissingVMProfile(name) {
  if (!connectionState.connectIface) throw vmError('NO_CONNECTION', 'Not connected to libvirt');
  const domPath = await resolveVM(name);
  let profile;
  const changed = await redefineVM(domPath, (dom) => {
    profile = getWispProfile(dom);
    if (profile) return false;
    profile = profileFromDefinition(dom);
    setWispProfile(dom, profile);
    return true;
  }, {
    defineError: (err) => vmError('LIBVIRT_ERROR', `Failed to set the profile of VM "${name}"`, err.message),
  });
  return { changed, profile };
}

/**
 * Write the nested virtualization of a VM defined before the setting was written either
 * way (`settleNestedVirt`), for a state migration. Defines only when something differs.
 * Returns `{ changed, nestedVirt, feature, refused }`: the setting, the host processor's
 * name for it (null, and nothing is changed, when libvirt does not name the maker), and
 * libvirt's words when it refuses the definition back, as it does for a VM this host can
 * no longer run. A libvirt that cannot be reached throws.
 */
export async function settleVMNestedVirt(name) {
  const domPath = await resolveVM(name);
  const feature = await getHostVirtFeature();
  if (!feature) return { changed: false, nestedVirt: null, feature, refused: null };
  let nestedVirt;
  let refused = null;
  try {
    const changed = await redefineVM(domPath, (dom) => {
      const differs = settleNestedVirt(dom, feature);
      nestedVirt = readNestedVirt(dom.cpu);
      return differs;
    }, {
      defineError: (err) => {
        refused = err.message;
        return vmError('LIBVIRT_ERROR', `Failed to write the nested virtualization of VM "${name}"`, err.message);
      },
    });
    return { changed, nestedVirt, feature, refused };
  } catch (err) {
    if (refused === null) throw err;
    // A libvirt that went away fails the define in the same way, and fails this read too.
    await hasSavedDefinition(domPath);
    return { changed: false, nestedVirt: null, feature, refused };
  }
}

/**
 * Every listen address in the parsed domain's `<graphics>` elements, as
 * `{ graphics, address, set(address) }`: the `listen` attribute and each
 * `<listen type='address' address='…'/>` child. Other listen types (network,
 * socket, none) carry no address of their own and are not listed.
 */
function graphicsListenRefs(dom) {
  const refs = [];
  for (const g of dom?.devices?.graphics || []) {
    if (!g || typeof g !== 'object') continue;
    const type = g['@_type'] || null;
    if (g['@_listen'] != null) {
      refs.push({ graphics: type, address: g['@_listen'], set: (a) => { g['@_listen'] = a; } });
    }
    const children = g.listen == null ? [] : (Array.isArray(g.listen) ? g.listen : [g.listen]);
    for (const l of children) {
      if (l && typeof l === 'object' && l['@_type'] === 'address' && l['@_address'] != null) {
        refs.push({ graphics: type, address: l['@_address'], set: (a) => { l['@_address'] = a; } });
      }
    }
  }
  return refs;
}

/**
 * Listen addresses of a VM's saved (inactive) graphics definition:
 * `[{ graphics: 'vnc'|'spice'|…, address }]`, one per `listen` attribute and
 * `<listen type='address'>` child.
 */
export async function getGraphicsListen(name) {
  if (!connectionState.connectIface) throw vmError('NO_CONNECTION', 'Not connected to libvirt');
  const domPath = await resolveVM(name);
  const parsed = parseDomainRaw(await getDomainXML(domPath, { inactive: true }));
  if (!parsed.domain) throw vmError('PARSE_ERROR', 'Failed to parse domain XML');
  return graphicsListenRefs(parsed.domain).map(({ graphics, address }) => ({ graphics, address }));
}

/**
 * Point every listen address of the VM's saved graphics definition (see
 * getGraphicsListen) at `address`, leaving the rest of the XML as libvirt
 * returned it. Defines only when something differs. A running VM keeps its
 * current listener until its next start — the caller knows whether that needs
 * flagging. Returns `{ changed, previous }` (the distinct addresses replaced).
 */
export async function setGraphicsListen(name, address) {
  if (!connectionState.connectIface) throw vmError('NO_CONNECTION', 'Not connected to libvirt');
  if (typeof address !== 'string' || !address) throw vmError('CONFIG_ERROR', 'Listen address must be a non-empty string');
  const domPath = await resolveVM(name);
  let previous = [];
  const changed = await redefineVM(domPath, (dom) => {
    const stale = graphicsListenRefs(dom).filter((r) => r.address !== address);
    if (stale.length === 0) return false;
    previous = [...new Set(stale.map((r) => r.address))];
    for (const r of stale) r.set(address);
    return true;
  }, {
    defineError: (err) => vmError('LIBVIRT_ERROR', `Failed to update the graphics listen address of VM "${name}"`, err.message),
  });
  return { changed, previous };
}
