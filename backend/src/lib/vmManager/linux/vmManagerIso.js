/**
 * CDROM / ISO attach and eject.
 * XML handled via fast-xml-parser (parse/build), not regex.
 */
import {
  getDomainState,
  getDomainXML,
  getDomainObjAndIface,
  vmError,
} from './vmManagerConnection.js';
import { extractDiskSnippet } from './vmManagerDisk.js';
import { buildDiskXml, setWispPendingRestart } from './vmManagerXml.js';
import { refreshVMListCache, resolveVM } from './vmManagerList.js';
import { redefineVM } from './vmManagerDefine.js';
import { cdromElement } from './vmManagerDevices.js';
import { isShutOff } from './libvirtConstants.js';

/**
 * Attach an ISO to a CDROM slot.
 * @param {string} name - VM name
 * @param {string} slot - target dev (e.g. 'sdc')
 * @param {string} isoPath - absolute path to the ISO file, checked by the caller
 * @param {{ createIfMissing?: boolean }} [opts] - createIfMissing: add a slot the
 *   VM lacks to its saved definition instead of throwing DISK_NOT_FOUND, and flag
 *   a VM that is on for a restart (cloud-init's `sde`, made when first needed)
 */
export async function attachISO(name, slot, isoPath, opts = {}) {
  const { createIfMissing = false } = opts;
  const domPath = await resolveVM(name);
  const state = await getDomainState(domPath);
  const { iface } = await getDomainObjAndIface(domPath);
  const isOn = !isShutOff(state.code);

  const fullXml = await getDomainXML(domPath);
  const disk = extractDiskSnippet(fullXml, slot);

  if (!disk) {
    if (!createIfMissing) {
      throw vmError('DISK_NOT_FOUND', `CDROM slot ${slot} not found in VM "${name}"`);
    }
    // A new SATA CD-ROM cannot be hot-plugged: the slot is added to the saved
    // definition, whatever the state, and a VM that is on gets it at its next
    // start (flagged, as an edit is). The saved definition may already hold the
    // slot, added while the VM ran: its media is set there.
    await redefineVM(domPath, (dom) => {
      if (!dom.devices) throw vmError('PARSE_ERROR', 'Invalid domain XML');
      const disks = Array.isArray(dom.devices.disk) ? dom.devices.disk : dom.devices.disk ? [dom.devices.disk] : [];
      const saved = disks.find((d) => d.target?.['@_dev'] === slot);
      if (saved) {
        saved['@_type'] = 'file';
        saved.source = { '@_file': isoPath };
      } else {
        dom.devices.disk = [...disks, cdromElement({ slot, path: isoPath })];
      }
      if (isOn) setWispPendingRestart(dom, new Date().toISOString());
    }, {
      defineError: (err) => vmError('LIBVIRT_ERROR', `Failed to attach ISO to ${slot}`, err.message),
    });
    if (isOn) refreshVMListCache();
    return;
  }

  disk['@_type'] = 'file';
  disk.source = { '@_file': isoPath };

  const flags = isOn ? 3 : 2;
  try {
    await iface.UpdateDevice(buildDiskXml(disk), flags);
  } catch (err) {
    throw vmError('LIBVIRT_ERROR', `Failed to attach ISO to ${slot}`, err.message);
  }
}

/**
 * Eject the ISO from a CDROM slot.
 * @param {string} name - VM name
 * @param {string} slot - target dev
 * @param {{ removeSlot?: boolean }} [opts] - removeSlot: a missing slot is already
 *   done (no DISK_NOT_FOUND), and a VM that is off loses the device too
 *   (cloud-init's `sde`, once cloud-init is disabled)
 */
export async function ejectISO(name, slot, opts = {}) {
  const { removeSlot = false } = opts;
  const domPath = await resolveVM(name);
  const state = await getDomainState(domPath);
  const { iface } = await getDomainObjAndIface(domPath);
  const isOn = !isShutOff(state.code);

  const fullXml = await getDomainXML(domPath);
  const disk = extractDiskSnippet(fullXml, slot);
  if (!disk) {
    if (removeSlot) return;
    throw vmError('DISK_NOT_FOUND', `CDROM slot ${slot} not found in VM "${name}"`);
  }

  delete disk.source;

  const flags = isOn ? 3 : 2;
  try {
    await iface.UpdateDevice(buildDiskXml(disk), flags);
  } catch (err) {
    throw vmError('LIBVIRT_ERROR', `Failed to eject ${slot}`, err.message);
  }

  if (removeSlot && !isOn) {
    await redefineVM(domPath, (dom) => {
      if (!dom.devices?.disk) return false;
      const disks = Array.isArray(dom.devices.disk) ? dom.devices.disk : [dom.devices.disk];
      dom.devices.disk = disks.filter((d) => !d.target || d.target['@_dev'] !== slot);
      return true;
    }, {
      defineError: (err) => vmError('LIBVIRT_ERROR', `Failed to remove ${slot}`, err.message),
    });
  }
}
