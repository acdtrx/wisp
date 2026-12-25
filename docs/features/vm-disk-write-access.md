# A VM's disk resizes whoever libvirt left it with

## What it is for

libvirt gives a VM's disk image to QEMU's user and group while the VM runs, and gives
it back to its former owner at stop. After an unclean host stop it forgets that owner:
from then on a stopped VM's disk stays with QEMU's user. Wisp made its images `0644`,
so it could no longer write such a disk, and a resize was refused with
`DISK_NOT_FOUND`, as if the image were missing.

Wisp leaves libvirt's ownership handling alone and makes every disk image
group-writable instead. The deploy user is in QEMU's group, so Wisp can write an image
whichever of the two holds it. An image Wisp still cannot write is refused with a code
that says so.

The owner libvirt forgot comes back where it costs nothing: setup, which runs as root
at the install and at every update, gives a stopped VM's disk back to the deploy user.
A VM that is running then keeps QEMU's until an update finds it stopped. Nothing else
changes an owner: no helper, no unit at boot.

## The specs it changes

Written by the design session with this file, and agreed with it:

- `specs/VM-MANAGEMENT.md`, Disk provisioning: "Every disk image is group-writable".
- `specs/DEPLOYMENT.md`, Setup: the deploy user is in the group libvirt runs QEMU
  under, every disk image a VM definition names is group-writable, and a stopped VM's
  is back with the deploy user.
- `specs/API-VMS.md`, the resize's 422s, and `specs/ERROR-HANDLING.md`:
  `DISK_NOT_WRITABLE`.

The builder edits none of these. It reports each sentence its work makes untrue, with
file and line. `README.md` and `CHANGELOG.md` are the builder's.

## Stored data

No definition and no record changes. At the update that brings this, setup changes the
mode of the disk images that exist and the owner of those whose VM is stopped.

## Verification

- Unit tests for what needs no host: the new code's status and message.
- Everything else is checked on tini (`CODING-RULES.md` §14) with throwaway VMs only,
  removed when the builder is done. A disk is handed to QEMU's user by hand (`chown`),
  which is the state libvirt leaves after an unclean host stop: the host is not crashed
  for it.
- The group libvirt runs QEMU under differs between the supported distributions. The
  builder reads it on Debian 13 and on Ubuntu 24.04 (a throwaway VM running the
  installer, where tini is not one of them) before building the setup step.

## Milestones

### 1. A disk libvirt left with QEMU resizes

- A VM created with a new disk, a VM created from a library image, a disk added to a
  stopped VM and a VM restored from a backup each have their disk images at mode `0660`
  on the host.
- With such a VM stopped and its disk given to QEMU's user and group by hand, a resize
  from the VM's page succeeds: the page shows the new size, the VM starts, and the
  guest sees a disk of that size.
- After that VM is started and stopped once more, another resize succeeds.
- On a host with a stopped VM made before this feature, its disk `0644` and QEMU's:
  after the update's setup the image is `0660` and the deploy user's, and it resizes.
  Started and stopped once more, it is still the deploy user's.
- A VM that runs through the update keeps running, its image `0660` and still QEMU's.
- A second setup run reports the step in place and changes no file.
- On Debian 13 and on Ubuntu 24.04, after setup, `id <deploy-user>` lists the group a
  running VM's disk image has.

### 2. An image Wisp cannot write says so

- With a VM stopped and its disk made `root:root`, mode `0644`, by hand, a resize
  answers 422 `DISK_NOT_WRITABLE`. The VM's page shows that Wisp cannot write the
  image, and the image's size is unchanged.
- With the image file moved away, a resize answers 422 `DISK_NOT_FOUND`, as before.
