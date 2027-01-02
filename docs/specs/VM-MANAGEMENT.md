# VM management

How a VM lives: its states, its definition, its files and what a change to it does. The
profiles and their settings are the table in `lib/vmProfiles.js`, the fields and their
limits are the schemas in `routes/vms.js`, and the values those leave open are in
[API-VMS.md](API-VMS.md); this file holds what they do not show.

## States

- A VM is **shut off** in libvirt's `shutoff` state alone, and **on** in every other:
  paused, shutting down and crashed included. A guest that is shutting down still has QEMU
  holding its disks.
- What needs the disks closed takes only a VM that is shut off: attaching, detaching or
  resizing a disk, a rename, a backup. A VM that is on gets its CD and USB changes live,
  counts in the host's running VMs and allocations, and is marked as needing a restart by
  an edit.
- Start acts on a VM that is shut off. Stop, reboot and suspend act on a running VM, and
  resume on a paused one. Force stop acts on any VM that is on. A paused VM is resumed or
  force-stopped: its guest cannot act on a stop.
- **Stop asks the guest to shut down and waits until the VM is off**, whatever turned it
  off. A guest that is still on after 5 minutes fails the stop, and the VM is left as it
  is. A second stop joins the one that waits, and a force stop is accepted meanwhile.
- Every command on a VM takes its operation lock, and one that finds the lock held is
  refused ([BACKUPS.md](BACKUPS.md)).

## Names

- A VM's name is a path segment: its directory is `<vmsPath>/<name>/`. The rule is
  `lib/validation.js`; it takes a name as sent, so surrounding spaces are refused.
- A libvirt domain whose name breaks the rule is listed but answers on no route until it
  is renamed outside Wisp (`virsh domrename`).
- A transient domain (`virsh create`, no saved definition) is not Wisp's: it is not listed
  and every route answers `VM_NOT_FOUND`. Its name is taken all the same.

## Creation

- A create names a profile, takes its settings from it, and whatever else the request
  sends wins. The VM keeps the profile's name; later edits change its settings and never
  its profile. A domain Wisp neither created nor migrated has none.
- First boot setup belongs to the `linux` profile, at create and afterwards
  ([CLOUD-INIT.md](CLOUD-INIT.md)).
- **The name must be free in libvirt and on disk.** A directory of that name, usually left
  by a delete that kept the disks, refuses the create (`VM_DIR_EXISTS`): a new VM takes
  over no file it did not make.
- A copy of a VM is its backup restored as a new one, and so is a VM rolled back
  ([BACKUPS.md](BACKUPS.md#restoring)).
- A create that fails removes the directory it made. A failure to turn on autostart is
  logged, and the VM stands.
- Firmware and a disk's bus are set at create, or when the disk is added, and stay.
- **Every VM has the Q35 machine and the host's CPU**, and neither is a setting. The guest
  sees the host's processor with all it offers; a named CPU model is for moving a running
  VM between hosts, which Wisp does not do. A VM that has another machine or CPU model,
  made by an earlier Wisp or outside it, keeps it through every edit.
- **A VM made with Secure Boot has it enforced**, with Microsoft's keys enrolled: Windows
  11 and a signed Linux boot, and an unsigned loader does not. It reads back as
  `uefi-secure`.
- libvirt makes a UEFI VM's variables file, `VARS.fd` in the VM's directory, from the
  firmware's template at the first start.

## Disks

- A VM has two disk slots (`sda`, `sdb`), two CD slots (`sdc`, `sdd`) that are there even
  when empty, and `sde` for the first boot setup's disk.
- An existing image given at create is copied into the VM's directory as qcow2, and the
  library's file is untouched. An image attached later is used where it is.
- A disk added to a VM takes a free slot. A new one gets the lowest `disk<N>.qcow2` no
  file has, so a file's number need not match its slot.
- Detaching a disk keeps its file. A disk only grows.

### Disk image modes

- libvirt gives a disk to QEMU's user and group while the VM runs, and an unclean host
  stop can leave it there. So an image that is Wisp's has mode `0660` and the deploy user
  is in QEMU's group: Wisp can write it whichever of the two holds it.
- Wisp sets the mode on an image it creates, copies in or restores, and on an attached one
  its own user holds. The backend never changes an image's owner.
- Setup repairs the mode of the images under `vmsPath`, and the owner of a stopped VM's.
  It leaves an image anywhere else as it is ([DEPLOYMENT.md](DEPLOYMENT.md)).

### Untrusted images

An image's content is not trusted: a qcow2 can name any host file as its backing file or
its external data file, and a vmdk any as its extents.

- **Every `qemu-img` call names the format**, since probing decides by content. A VM's own
  disk is read as its definition's driver type, and as raw when it has none, as libvirt
  reads it.
- A library image is read as the format its extension gives: `.qcow2`, `.raw`, and `.img`
  as qcow2 when it carries the qcow2 header and raw otherwise. Any other is refused
  (`DISK_FORMAT_UNSUPPORTED`); `qemu-img convert -O qcow2` on the host makes it usable.
- An image with a backing file or an external data file is refused before it is copied,
  attached or resized (`DISK_IMAGE_UNSAFE`). A VM's disk that is an overlay, from a
  snapshot made outside Wisp, resizes once it is flattened.
- An attached image is defined with the format it was checked as.

### Allowed paths

A disk or ISO path from a caller must lie in the image library or in this VM's own
directory, once the symlinks of the path and of both roots are followed: libvirt would
hand QEMU any other host file. The check is `lib/paths.js`; the VM manager itself takes
any path.

## Renaming

- A rename needs the VM shut off. It moves the VM's directory to the new name and rewrites
  the disk, firmware and variables paths under it. A step that fails rolls back the ones
  before it.
- The new name must be free in libvirt and on disk, as at create.
- A rename sent with other changes runs first, with its follow-ups. If the rest then
  fails, the rename stands.
- A VM whose files sit in a directory of another name keeps working from there: a rename
  moves nothing and rewrites no path. That is also the case after a rename made outside
  Wisp.
- The sidebar section and the last backup attempt follow the VM to its new name. A failure
  there is logged.
- A backup taken before the rename stays in the old name's folder, and is still the VM's
  ([BACKUPS.md](BACKUPS.md#what-a-backup-is)).

## Deletion

- A VM that is on is force-stopped first, and one that cannot be stopped is not deleted.
  Nor is one whose definition cannot be read: whether to keep its variables file would be
  a guess.
- libvirt's own record of snapshots made outside Wisp goes with the VM.
- **With its disks**, the VM's directory goes with everything in it. A directory that
  cannot be removed fails the delete with `VM_DELETE_INCOMPLETE`: the VM is gone, and the
  error names what is left.
- **Without them**, the directory stays as it is and blocks the name for a create or a
  restore. To use a kept disk again, move it into the image library and create a VM from
  it.
- libvirt removes the variables file only when the disks go and the file is in this VM's
  directory: any other may be another VM's.
- A vTPM's state goes with the VM, whether its disks stay or not, and no restore brings it
  back: what the guest sealed to it, a BitLocker key above all, is lost
  ([BACKUPS.md](BACKUPS.md)).
- The VM's section and last backup attempt go with it.

## Changing a VM

- **The saved definition is what Wisp reads and changes.** An edit of a VM that is on
  shows at once and applies when the VM is stopped and started. Only what exists while it
  runs, such as the VNC port, comes from the live one.
- CDs and USB devices change live on a VM that is on, and in the saved definition too.
  Everything else is saved only, a new `sde` slot included: a SATA CD drive cannot be
  hot-plugged.
- **Every change to an existing definition goes through `redefineVM`**
  (`vmManagerDefine.js`), one at a time per VM. It starts from the inactive definition,
  since the live one lacks the edits that await a restart, and reads it with its secrets,
  so a console password set outside Wisp survives. Create and restore are the only other
  defines.
- **Two changes bypass it.** Putting an ISO in a CD slot the VM has or ejecting it, in any
  state, and a USB change on a VM that is on, go to libvirt's own device calls, which
  write the saved definition too. They do not wait their turn behind `redefineVM`'s
  writes.
- Create and edit build a device's element in the same place, `vmManagerDevices.js`.
- The parser keeps every value as the string libvirt wrote: a coerced one would be written
  back changed (a VM named `007`). A reader that needs a number converts it.
- Wisp's own settings for a VM live in the definition's `<metadata>`, in `wisp:prefs`: the
  icon, the profile and the restart flag. Each writer touches its own.

### Restart-required flag

- The flag, `pendingRestart: { since }`, says when a change the running QEMU does not have
  was saved. It is the same flag, under the same rule, as a container's.
- It is in force until a QEMU process of the VM has started after `since`. So a VM that is
  shut off still reports it, and a guest reboot keeps it, since the process stays. A stop
  and a start apply the change.
- An edit sets it when the VM is on and its definition changed outside `<metadata>`: the
  icon and autostart ask for no restart, and sending a current value again usually changes
  nothing. A CD slot added to a VM that is on sets it too, and so does a state migration
  whose change the running guest should have, through `setVMPendingRestart`. The one that
  settled nested virtualization sets none.
- A read reports a flag in force and writes nothing. A flag no longer in force is dropped
  when libvirt says the VM started, and at each connect to libvirt. When the start time
  cannot be read, the flag stays.

## Conventions of the definition

- The CPU count is a full topology: one socket, one thread per core, and as many cores as
  asked for.
- **Graphics listen on `127.0.0.1` only**: QEMU's VNC has no password, so the way in is
  Wisp's console ([CONSOLE.md](CONSOLE.md)). A restore keeps the graphics its backup has.
- **Nested virtualization is written either way**, as the host processor's own feature
  (`vmx` on Intel, `svm` on AMD): required when on, disabled when off. So off is off for
  a guest that has the host's CPU, which would otherwise bring the feature with it. A VM
  whose definition names neither, as one made outside Wisp may, reads as on when it has
  the host's CPU or a model like it (`host-model`), and as off otherwise. On a host whose
  processor maker libvirt does not name, a create writes no line and the setting cannot
  be changed.
- The Windows tuning follows `osType`: the Hyper-V features, a clock on local time and the
  Hyper-V timer. A change of it leaves the VM's other features and the clock's other
  timers as they are. A TPM is a setting of its own. libvirt reads back `osType` as `hvm`
  for any VM: `features.hyperv` tells a tuned one.
- An adapter carries no VLAN tag. A VM joins a VLAN through that VLAN's bridge
  ([API-HOST.md](API-HOST.md#vlan-bridges)).

## USB devices

- A device passes through by its `vendorId:productId`. It follows the kind of device and
  not the port, and two alike cannot be told apart.
- It attaches and detaches at any time. On a VM that is shut off the change waits in the
  definition for the next start. A guest may give a device up some time after the detach
  was accepted: it leaves the VM's list, and an open page, when the guest has.
- A device unplugged from the host stays attached until someone detaches it, which works
  without the device.
- The host's list comes from sysfs, with no `lsusb` ([API-HOST.md](API-HOST.md)).

## Local DNS (mDNS)

- Wisp publishes no `.local` name for a VM: the guest announces its own, and a second one
  from the host would conflict with it. First boot setup installs avahi in a Linux guest
  for this.
- Containers reach a VM by that name as they reach any other on the LAN
  ([CONTAINERS-NETWORK.md](CONTAINERS-NETWORK.md)).
- A VM's stop starts the recovery of container names stuck in probing, because its network
  interface goes with it.

## Connection to libvirt

- Wisp reconnects by itself when libvirt goes away, and when it was not there at boot.
  Until then VM operations fail with `NO_CONNECTION`.
- **The VM list is every VM or an error**, never an empty list for one that could not be
  read.
- The list is cached. It is read again on libvirt's events, on Wisp's own changes, when a
  QEMU binary is replaced on disk, and after any libvirt call that failed. Each host stats
  tick asks libvirt one question, so a stopped libvirt shows while a tab is open.
- The state migrations connect without events: they try once, and no list is cached.
- A libvirt call past its bound fails with `LIBVIRT_ERROR`, though libvirt may still carry
  it out.
