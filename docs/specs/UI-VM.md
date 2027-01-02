# UI: the VM page

What a VM's page and the New VM form do. The shell, the shared components and what every
workload page has in common are in [UI.md](UI.md), and how a view, an edit and an action
behave in `FRONTEND-RULES.md`.

## Header

- The icon, the name, the state and what kind of VM it is; the tabs Overview and Console,
  where the window is wide enough for a console ([CONSOLE.md](CONSOLE.md)); Start, or Stop
  and Restart; and a More menu with the rest.
- An action that cannot run now is disabled and says why: a host that cannot run VMs, a
  job on this VM, a VM in the wrong state.
- Stop runs until the guest is off. A guest that does not shut down shows as that job's
  failure, and Force stop stays available meanwhile.
- **Restart reboots the guest, which keeps the running settings.** So while a saved change
  waits, or the host's QEMU was replaced, the header says "Stop and start to apply".

## Figures

- While the VM runs: its address, host name and uptime, then CPU and the disk and network
  rates. The address and the host name come from the guest agent.
- Stopped or paused, the figures say so.

## Groups

In this order:

- **Size**: cores and memory, from a preset or custom.
- **Disks and media**: up to two disks and two CDs. Removing a disk detaches it, and its
  file stays. A CD shows while it holds an ISO.
- **Network**: the adapters. A VM keeps at least one.
- **First boot setup**, for a VM whose profile has it ([below](#first-boot-setup)).
- **USB devices**: attach offers the host's devices this VM does not have. An attached one
  the host has lost reads "Not on the host now" and can still be detached.
- **Start-up**: whether the VM starts with the host.
- **System**: the profile, "Unknown" for a VM Wisp neither created nor migrated, and the
  settings in one line. Expert settings holds the technical ones. View XML shows the
  definition. The machine and the CPU model are no settings: the line names them only for
  a VM that has another than Wisp makes.

**The lock.** Size, disks, Network and Expert settings need the VM shut off, and so do
Rename and Back up now. While it is on, their actions are disabled with "stop the VM
first", and a small lock stands by the group's title, which gives the reason on hover
and on a tap. CDs, first boot setup, USB devices,
Start-up and the XML work at any time.

## First boot setup

- A stored setup shows as text, with "Off" for one that is switched off. Saving it turns
  it on; Remove, which asks first, is the way off.
- An empty host name saves the VM's name as it is then. The setup keeps that host name
  when the VM is renamed.
- An empty password field keeps the stored password. A control beside it removes the
  stored one on save, which asks first.
- **SSH keys** are picked from Wisp's list ([SETTINGS.md](SETTINGS.md)), and a key pasted
  here joins that list. A key the VM holds and the list does not is a row of its own, and
  stays until it is unchecked. Two copies of a key are the same one when their type and
  data match.
- A change reaches a guest that has booted already at its next boot, and the form says so.

## New VM

- The form asks for a name, what the VM runs, an image, a size and a disk; the server sets
  the rest from the profile. What it runs is a Linux image, a Linux installer, Windows 11
  or other, and it decides which library images are offered and where size and disk start.
- A Linux image also takes a user, a password and SSH keys, the list's default ones
  preselected. Its host name is made from the VM's name, and package update starts off.
- Windows 11 takes a driver ISO in the second CD, preselected when the library has a
  `virtio-win` one.
- A library disk image is copied and grown to the disk size; a larger one keeps its own.
- On a host that cannot run VMs, Create is off and the form says why.
- The VM is created shut off, and its page opens if the user is still on the form.
