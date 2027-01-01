# A VM's fixed hardware, and four create and edit values

What a VM is made and edited with, where the backlog's "To verify" list says Wisp writes
something libvirt, QEMU or cloud-init does not take. The specs on this branch say the
product as it will be: `API-VMS.md`, `VM-MANAGEMENT.md`, `CLOUD-INIT.md`, `UI-VM.md`,
`ERROR-HANDLING.md` (`git diff main -- docs/specs`).

## What changes, and what for

**The machine and the CPU model are no settings.** The operator runs one host and would
never choose them; one of the three CPU choices ("Generic x86-64", `qemu64`) is written as
a `<cpu mode>` libvirt does not have, and a machine type is an unchecked string.

- Every VM is made on Q35 with the host's CPU (`host-passthrough`).
- No path names another: not the page, the REST API, MCP or the CLI. A request that sends
  `cpuMode` or `machineType` is refused as any unknown key is.
- A VM that has another machine or CPU model, made by an earlier Wisp or outside it,
  keeps it through every edit (a change of cores or of nested virtualization included),
  and its answer and its page say what it has.

**The seed has no network section.** It is a `network:` key in user-data, which
cloud-init does not read. It goes. A guest keeps getting its address by DHCP on its
first adapter.

The section had one effect, through the instance id, which is hashed from user-data: a
new MAC for the first adapter gave a new id. That stays, since cloud-init's own default
matches the adapter by its MAC and writes it only for a new id: the id follows the VM's
name, the seed's content and the first adapter's MAC. A create knows that MAC when it
builds the seed, so a save with nothing edited keeps the id from the first one on.

**Secure Boot.** A VM created with `uefi-secure` has Secure Boot enforced in the guest,
with Microsoft's keys enrolled, and reads back as `uefi-secure`. Today the create never
marks the loader as secure, so it reads back as `uefi`; whether today's guest enforces it
is not known, and is the first thing to find out on the host. A VM an earlier Wisp made
stays as it is: say in the report what such a VM has.

**A start of a VM that is on** is refused in the request, before a job exists, with
`VM_ALREADY_RUNNING`; for a paused VM the message says to resume it. Today a paused VM's
start is accepted and its job fails with `LIBVIRT_ERROR`.

**A `bridge` adapter edited without `source`** joins the default bridge, as one does at
create, with the same refusal when the host has no default bridge.

**A disk made at create has its profile's bus** when the request names none, the disk
made without `disk` too. Today a `windows-11` VM created without `disk` gets a VirtIO
disk, where its profile asks for SCSI.

## Not in this work

- A `network-config` file in the seed, and anything for a second adapter.
- A migration of existing VMs: none is changed.
- The VM profiles other than removing the machine and the CPU model from them.

## Verification

Unit tests cover what a caller can observe without a host. The rest is checked on
tini.local, the Linux test host, with the branch deployed by `scripts/push.sh`:

- A `linux` VM from the Ubuntu cloud image in tini's library is created and boots, gets an
  address, and its first boot setup runs (user, password, hostname). A save of the setup
  with nothing edited keeps the seed's instance id.
- That VM, backed up, deleted and restored under its own name, boots with an address. So
  does one whose first adapter's MAC was changed and whose setup was then saved again.
- A VM created with `uefi-secure` boots that image with Secure Boot on, as the guest
  itself reports it, and reads back as `uefi-secure`.
- A `windows-11` VM created without `disk` has a SCSI disk. It need not boot.
- A paused VM's start answers 409 at once; a resume then works.
- An adapter saved without `source` is on the default bridge.
- A VM defined with `host-model`, and one on an i440fx machine (defined by hand with
  `virsh`, as a VM from outside Wisp is), keeps both through an edit of its cores, and its
  page and answer name them.
- A create that sends `cpuMode` or `machineType` is refused, over REST and over MCP.

On tini: throwaway VMs only, under names that begin `t-`, removed with their disks when
done. The VMs already there and the library's files are not touched, and nothing is
downloaded. API tokens made for the checks are revoked.
