/**
 * VM create, delete; domain XML building.
 */
import { mkdir, rm, lstat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { execFile as execFileCb } from 'node:child_process';
import { promisify } from 'node:util';

import dbus from 'dbus-next';

import { connectionState, domainExists, getDomainState, getDomainXML, getDomainObjAndIface, getLibvirtInterface, vmError, generateMAC } from './vmManagerConnection.js';
import { parseDomainRaw, buildXml, setWispProfile } from './vmManagerXml.js';
import { validateVMName } from './vmManagerValidation.js';
import { getVMBasePath, getVmsPath } from './vmManagerPaths.js';
import {
  resizeDisk as resizeDiskImage, copyAndConvert, getDiskInfo, imageFormatForFile, inspectDiskImage,
  makeDiskImageGroupWritable,
} from '../../storage/index.js';
import { getHostVirtFeature } from './vmManagerHost.js';
import { writeNestedVirt } from './vmManagerNestedVirt.js';
import { nicsWithDefaults } from './vmManagerNics.js';
import { refreshVMListCache, resolveVM } from './vmManagerList.js';
import { isShutOff } from './libvirtConstants.js';
import {
  blockDiskElement, cdromElement, scsiControllerElement, nicElement, graphicsElement, videoElement,
  memballoonElement, guestAgentChannelElement, tpmElement, rngElement,
} from './vmManagerDevices.js';

const execFile = promisify(execFileCb);

/** What every VM's `<cpu>` is: the host's own. No setting names another. */
const HOST_CPU = { '@_mode': 'host-passthrough', '@_check': 'none', '@_migratable': 'on' };

/** The processor's layout for `vcpus` cores: one socket, one thread a core. */
export function cpuTopology(vcpus) {
  return { '@_sockets': '1', '@_dies': '1', '@_cores': String(vcpus), '@_threads': '1' };
}

/**
 * The `<os>` parts of a firmware, UEFI asked for by what it has to do: libvirt picks the
 * host's image that does it, and writes the image, its variables' template and, with
 * Secure Boot, the secure loader and the SMM it needs into the definition. Secure Boot
 * without enrolled keys would be a firmware that has it and enforces nothing. `{}` for BIOS.
 */
function firmwareElements(firmware, nvramPath) {
  if (firmware !== 'uefi' && firmware !== 'uefi-secure') return {};
  const secure = firmware === 'uefi-secure';
  return {
    '@_firmware': 'efi',
    firmware: {
      feature: [
        { '@_enabled': secure ? 'yes' : 'no', '@_name': 'secure-boot' },
        ...(secure ? [{ '@_enabled': 'yes', '@_name': 'enrolled-keys' }] : []),
      ],
    },
    nvram: { '#text': nvramPath },
  };
}

/**
 * Set what an operating system asks of a definition (mutates dom): Windows gets the
 * Hyper-V features, a clock on local time and the Hyper-V timer, Linux none of them.
 * The rest stays: the other features (Secure Boot needs its SMM) and the clock's other
 * timers, which a VM made outside Wisp has. Every VM has ACPI: a guest without it
 * neither boots a current Linux to its network nor hears a shutdown request.
 */
export function tuneForOs(dom, osType) {
  const windows = osType === 'Windows';
  const { hyperv: _hyperv, ...features } = dom.features || {};
  dom.features = { ...features, acpi: features.acpi ?? {} };
  if (windows) {
    dom.features.hyperv = {
      '@_mode': 'custom',
      relaxed: { '@_state': 'on' },
      vapic: { '@_state': 'on' },
      spinlocks: { '@_state': 'on', '@_retries': '8191' },
      vpindex: { '@_state': 'on' },
      synic: { '@_state': 'on' },
      stimer: { '@_state': 'on' },
      reset: { '@_state': 'on' },
    };
  }

  // One timer reads back as an object, several as a list.
  const { timer = [], ...clock } = dom.clock || {};
  const timers = [timer].flat().filter((t) => t?.['@_name'] !== 'hypervclock');
  if (windows) {
    dom.clock = { ...clock, '@_offset': 'localtime', timer: [...timers, { '@_name': 'hypervclock', '@_present': 'yes' }] };
    return;
  }
  if (clock['@_offset'] === 'localtime') clock['@_offset'] = 'utc';
  const libvirtsDefault = timers.length === 0 && Object.keys(clock).every((key) => key === '@_offset' && clock[key] === 'utc');
  if (libvirtsDefault) delete dom.clock;
  else dom.clock = { ...clock, ...(timers.length ? { timer: timers } : {}) };
}

/**
 * @param {object} spec
 * @param {{ path: string, bus: string }[]} blockDisks Up to two entries: first → sda, second → sdb in domain XML.
 * @param {string|null} cdrom1Path
 * @param {string|null} cdrom2Path
 * @param {string|null} sdePath
 * @param {{ nics: object[], nvramPath: string, hostVirtFeature: string }} opts The adapters, each with its source and MAC; where a UEFI VM's variables go; the host processor's virtualization feature, if known (getHostVirtFeature).
 */
function buildDomainXML(spec, blockDisks, cdrom1Path, cdrom2Path, sdePath, { nics, nvramPath, hostVirtFeature }) {
  const name = spec.name;
  const uuid = randomUUID();
  const memoryKiB = (spec.memoryMiB || 1024) * 1024;
  const vcpus = Math.max(1, parseInt(spec.vcpus, 10) || 1);
  const bootOrder = spec.bootOrder || ['hd', 'cdrom', 'network'];
  const bootMenu = spec.bootMenu !== false;
  const memBalloon = spec.memBalloon !== false;
  const guestAgent = spec.guestAgent !== false;
  const vtpm = !!spec.vtpm;
  const virtioRng = spec.virtioRng !== false;
  const videoDriver = spec.videoDriver || 'virtio';
  const graphicsType = spec.graphicsType || 'vnc';

  const os = {
    ...firmwareElements(spec.firmware, nvramPath),
    type: { '@_arch': 'x86_64', '@_machine': 'q35', '#text': 'hvm' },
    boot: bootOrder.map(dev => ({ '@_dev': dev === 'hd' ? 'hd' : dev === 'cdrom' ? 'cdrom' : 'network' })),
  };
  if (bootMenu) os.bootmenu = { '@_enable': 'yes' };

  const controllers = blockDisks.some((d) => d.bus === 'scsi') ? [scsiControllerElement()] : [];
  const disks = blockDisks.map(({ path, bus }, i) => blockDiskElement({ slot: ['sda', 'sdb'][i], bus, path, format: 'qcow2' }));
  disks.push(cdromElement({ slot: 'sdc', path: cdrom1Path }));
  disks.push(cdromElement({ slot: 'sdd', path: cdrom2Path }));
  if (sdePath) disks.push(cdromElement({ slot: 'sde', path: sdePath }));

  const ifaces = nics.map((nic) => nicElement({
    type: nic.type || 'bridge',
    source: nic.source,
    mac: nic.mac,
    model: nic.model,
  }));

  const devices = {
    ...(controllers.length ? { controller: controllers } : {}),
    disk: disks,
    interface: ifaces,
    graphics: [graphicsElement(graphicsType)],
    video: [videoElement(videoDriver)],
    input: [{ '@_type': 'tablet', '@_bus': 'usb' }],
    memballoon: [memballoonElement(memBalloon)],
  };
  if (guestAgent) devices.channel = [guestAgentChannelElement()];
  if (vtpm) devices.tpm = [tpmElement()];
  if (virtioRng) devices.rng = [rngElement()];

  const dom = {
    '@_type': 'kvm',
    name,
    uuid,
    memory: { '@_unit': 'KiB', '#text': String(memoryKiB) },
    ...(memBalloon ? { currentMemory: { '@_unit': 'KiB', '#text': String(memoryKiB) } } : {}),
    vcpu: { '@_placement': 'static', '#text': String(vcpus) },
    cpu: { ...HOST_CPU, topology: cpuTopology(vcpus) },
    os,
    devices,
  };
  if (hostVirtFeature) writeNestedVirt(dom, spec.nestedVirt === true, hostVirtFeature);
  tuneForOs(dom, spec.osType);
  /* What the VM was made as, which the page shows and a later edit leaves alone. */
  if (spec.profile) setWispProfile(dom, spec.profile);
  return buildXml({ domain: dom });
}

/** Throws VM_EXISTS when libvirt already has a domain with this name, a transient one included. */
async function assertNoDomainNamed(name) {
  if (await domainExists(name)) throw vmError('VM_EXISTS', `VM "${name}" already exists`);
}

function vmDirExistsError(name, dir) {
  return vmError(
    'VM_DIR_EXISTS',
    `A directory for VM "${name}" already exists at ${dir} — choose another name or remove the directory`,
  );
}

/**
 * Pre-flight for create / restore-as-new: the name must be free both in
 * libvirt and on disk. A leftover directory (e.g. from "delete VM, keep disks")
 * is refused, never written into — a new VM only ever owns files it created.
 * Callers that build artifacts before the manager runs use this to fail fast;
 * the operations themselves stay authoritative via createOwnVMDir.
 */
export async function assertVMNameAvailable(name) {
  if (!connectionState.connectIface) throw vmError('NO_CONNECTION', 'Not connected to libvirt');
  validateVMName(name);
  await assertNoDomainNamed(name);
  const dir = getVMBasePath(name);
  try {
    await lstat(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  throw vmDirExistsError(name, dir);
}

/**
 * Create a new VM's own directory, exclusively: an existing path (directory,
 * file or symlink) is VM_DIR_EXISTS, atomically, so a caller that gets the path
 * back knows it created the directory and may remove it on failure.
 */
export async function createOwnVMDir(name) {
  await mkdir(getVmsPath(), { recursive: true });
  const dir = getVMBasePath(name);
  try {
    await mkdir(dir);
  } catch (err) {
    if (err.code === 'EEXIST') throw vmDirExistsError(name, dir);
    throw err;
  }
  return dir;
}

/** Remove a directory this operation created (rollback). */
export async function removeOwnVMDir(dir) {
  await rm(dir, { recursive: true, force: true }).catch((err) => {
    /* rollback is best-effort — the original error is what the caller reports */
    connectionState.logger?.warn?.({ err: err.message, dir }, '[vmManager] Failed to remove VM directory on rollback');
  });
}

/**
 * Create and define a new VM. Refuses (VM_EXISTS / VM_DIR_EXISTS) when the name
 * is taken in libvirt or `<vmsPath>/<name>/` already exists; on any failure
 * after creating that directory, removes it.
 * @param {object} spec
 * @param {{ onStep?: (step: string, data?: object) => void, populateVMDir?: (vmDir: string, ctx: { firstNicMac: string }) => Promise<void> }} [opts]
 *   populateVMDir: writes caller-owned files (e.g. the cloud-init seed ISO) into
 *   the freshly created VM directory before disks are provisioned; they share
 *   the directory's rollback.
 */
export async function createVM(spec, { onStep, populateVMDir } = {}) {
  const emit = (step, data) => { if (onStep) onStep(step, data); };
  if (!connectionState.connectIface) throw vmError('NO_CONNECTION', 'Not connected to libvirt');

  const s = spec;
  const name = s.name;
  validateVMName(name);

  emit('validating');
  await assertNoDomainNamed(name);
  // Before anything is created: it refuses a host with no bridge to join. The MACs are
  // given here so that populateVMDir knows the first adapter's.
  const nics = (await nicsWithDefaults(s.nics?.length ? s.nics : [{}]))
    .map((nic) => ({ ...nic, mac: nic.mac || generateMAC() }));
  const hostVirtFeature = await getHostVirtFeature();

  const disk = s.disk || {};
  const disk2 = s.disk2 || {};
  const primaryType = disk.type === undefined || disk.type === null ? 'new' : disk.type;
  if (primaryType === 'existing') {
    if (!disk.sourcePath) throw vmError('PARSE_ERROR', 'Existing image requires sourcePath');
  }
  if (disk2.type === 'existing') {
    if (!disk2.sourcePath) throw vmError('PARSE_ERROR', 'Existing image for second disk requires sourcePath');
  }

  const vmBasePath = await createOwnVMDir(name);
  try {
    await provisionAndDefineVM(s, vmBasePath, { emit, populateVMDir, primaryType, disk, disk2, nics, hostVirtFeature });
  } catch (err) {
    // Everything under vmBasePath was written by this call (the dir was created
    // exclusively above), so removing it undoes the whole attempt.
    await removeOwnVMDir(vmBasePath);
    throw err;
  }

  if (s.autostart) {
    try {
      const path = await connectionState.connectIface.DomainLookupByName(name);
      const props = await getLibvirtInterface(path, 'org.freedesktop.DBus.Properties');
      await props.Set('org.libvirt.Domain', 'Autostart', new dbus.Variant('b', true));
    } catch (err) {
      /* VM defined; autostart failure is non-fatal */
      connectionState.logger?.warn?.({ err: err.message, vm: name }, '[vmManager] Failed to set autostart');
    }
  }

  refreshVMListCache();
  // No `done` step here: the caller's job completion emits the terminal `done`.
  return { name };
}

/**
 * createVM body after the VM directory exists: caller files, disks, domain XML,
 * define. Any throw leaves cleanup to createVM (it removes the whole directory).
 */
async function provisionAndDefineVM(s, vmBasePath, { emit, populateVMDir, primaryType, disk, disk2, nics, hostVirtFeature }) {
  const name = s.name;

  // Caller-supplied files (e.g. a cloud-init seed ISO) are written into the
  // fresh directory before anything else, inside the same rollback scope.
  if (populateVMDir) await populateVMDir(vmBasePath, { firstNicMac: nics[0].mac });

  /* cdrom1Path / cdrom2Path are caller-provided absolute paths — the route
     resolves library-relative input and runs the security check before
     reaching vmManager. */
  const cdrom1Path = s.cdrom1Path || null;
  const cdrom2Path = s.cdrom2Path || null;

  /** Ordered non-none disk specs; first file is disk0.qcow2 → sda, second is disk1.qcow2 → sdb. */
  const physicalSpecs = [];
  if (primaryType && primaryType !== 'none') physicalSpecs.push(disk);
  if (disk2.type && disk2.type !== 'none') physicalSpecs.push(disk2);

  for (let i = 0; i < physicalSpecs.length; i++) {
    const dspec = physicalSpecs[i];
    const destPath = join(vmBasePath, `disk${i}.qcow2`);
    if (dspec.type === 'existing') {
      /* sourcePath is caller-provided absolute (route resolved + validated).
         Its content is not: read it only as the format its name gives, and
         refuse an image that would pull other host files into the copy. */
      const src = dspec.sourcePath;
      const srcFormat = await imageFormatForFile(src);
      await inspectDiskImage(src, { format: srcFormat });
      emit('copying', { percent: 0 });
      await copyAndConvert(src, destPath, (pct) => emit('copying', { percent: pct }), { srcFormat });
      await makeDiskImageGroupWritable(destPath);
      if (dspec.resizeGB != null && dspec.resizeGB > 0) {
        emit('resizing');
        const info = await getDiskInfo(destPath, { format: 'qcow2' });
        const currentGB = info.virtualSize / (1024 ** 3);
        if (dspec.resizeGB > currentGB) {
          await resizeDiskImage(destPath, dspec.resizeGB, { format: 'qcow2' });
        }
      }
    } else {
      emit('creating-disk');
      const sizeGB = Math.max(1, parseInt(dspec.sizeGB, 10) || 32);
      await execFile('qemu-img', ['create', '-f', 'qcow2', destPath, `${sizeGB}G`], { timeout: 20_000 }); // sparse: seconds at most
      await makeDiskImageGroupWritable(destPath);
    }
  }

  const blockDisksForXml = physicalSpecs.map((dspec, i) => ({
    path: join(vmBasePath, `disk${i}.qcow2`),
    bus: dspec.bus || 'virtio',
  }));

  // The cloud-init ISO is built by the caller (Wisp glue) through populateVMDir.
  // We just record the expected path so buildDomainXML can wire up the sde slot.
  let sdePath = null;
  if (s.cloudInit && s.cloudInit.enabled !== false) {
    emit('cloudinit');
    sdePath = join(vmBasePath, 'cloud-init.iso');
  }

  emit('defining');
  const xml = buildDomainXML(s, blockDisksForXml, cdrom1Path, cdrom2Path, sdePath, {
    nics, nvramPath: join(vmBasePath, 'VARS.fd'), hostVirtFeature,
  });

  if (!connectionState.connectIface) throw vmError('NO_CONNECTION', 'Not connected to libvirt');
  try {
    await connectionState.connectIface.DomainDefineXML(xml);
  } catch (err) {
    throw vmError('LIBVIRT_ERROR', `Failed to define VM "${name}"`, err.message);
  }
}

// libvirt VIR_DOMAIN_UNDEFINE_* flags (virDomainUndefineFlagsValues in
// libvirt-domain.h), declared inline since this is the only call site.
const VIR_DOMAIN_UNDEFINE_SNAPSHOTS_METADATA = 0x2;
const VIR_DOMAIN_UNDEFINE_NVRAM = 0x4;
const VIR_DOMAIN_UNDEFINE_KEEP_NVRAM = 0x8;

export async function deleteVM(name, deleteDisks = false) {
  const path = await resolveVM(name);
  const state = await getDomainState(path);
  const { iface } = await getDomainObjAndIface(path);

  // A VM that cannot be stopped is not deleted: undefining it would leave it
  // running, transient, with its disks removed under it. A Destroy that fails
  // because the guest finished shutting down meanwhile is a stopped VM.
  if (!isShutOff(state.code)) {
    try {
      await iface.Destroy(0);
    } catch (err) {
      if (!isShutOff((await getDomainState(path)).code)) {
        throw vmError('LIBVIRT_ERROR', `Failed to stop VM "${name}" before deleting it`, err.message);
      }
    }
  }

  // Detect UEFI before undefine so we can pass the right flag (otherwise
  // Undefine refuses on a domain with managed NVRAM). Also note where the
  // NVRAM file actually lives — if it's outside this VM's per-VM directory
  // (a domain defined outside Wisp), we must NOT pass VIR_DOMAIN_UNDEFINE_NVRAM
  // since libvirt would delete a file that may belong to another VM. A
  // definition that cannot be read leaves the flag unknown: the delete fails.
  const parsed = parseDomainRaw(await getDomainXML(path));
  const dom = parsed?.domain;
  if (!dom) throw vmError('PARSE_ERROR', `Failed to parse the definition of VM "${name}"`);
  const loaderNode = dom.os?.loader;
  const nvramNode = dom.os?.nvram;
  const hasNvram = !!nvramNode ||
    (typeof loaderNode === 'object' && loaderNode['@_type'] === 'pflash');
  let nvramFile = null;
  if (typeof nvramNode === 'string') nvramFile = nvramNode.trim();
  else if (nvramNode && typeof nvramNode === 'object' && typeof nvramNode['#text'] === 'string') {
    nvramFile = nvramNode['#text'].trim();
  }
  const ownVmDir = getVMBasePath(name);
  const nvramInOwnDir = nvramFile && (nvramFile === join(ownVmDir, 'VARS.fd') || nvramFile.startsWith(`${ownVmDir}/`));

  // The VM's directory goes whole or stays whole: with the disks kept, its NVRAM
  // is kept too (docs/specs/VM-MANAGEMENT.md, Deletion). A plain Undefine refuses
  // a VM with snapshot metadata, which one can carry from outside Wisp (`virsh
  // snapshot-create`): SNAPSHOTS_METADATA drops it with the domain.
  let undefineFlags = VIR_DOMAIN_UNDEFINE_SNAPSHOTS_METADATA;
  if (hasNvram) {
    // Only let libvirt delete the NVRAM file when it lives inside this VM's
    // own directory. Otherwise (defined outside Wisp, a file shared with another
    // domain, etc.) keep it — deleting could corrupt another VM.
    const safeToDeleteNvram = deleteDisks && nvramInOwnDir;
    undefineFlags |= safeToDeleteNvram ? VIR_DOMAIN_UNDEFINE_NVRAM : VIR_DOMAIN_UNDEFINE_KEEP_NVRAM;
  }

  try {
    await iface.Undefine(undefineFlags);
  } catch (err) {
    throw vmError('LIBVIRT_ERROR', `Failed to delete VM "${name}"`, err.message);
  }

  connectionState.vmStartTimes.delete(path);
  connectionState.prevVMStats.delete(path);
  refreshVMListCache();

  if (deleteDisks) {
    try {
      await rm(ownVmDir, { recursive: true, force: true });
    } catch (err) {
      throw vmError(
        'VM_DELETE_INCOMPLETE',
        `VM "${name}" was deleted, but its folder ${ownVmDir} could not be removed`,
        err.message,
      );
    }
  }
}
