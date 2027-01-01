# Nested virtualization off means off

The Expert settings switch "nested virtualization" (`nestedVirt` in the API) lets a guest
run VMs of its own. Today it does close to nothing. On adds a line that requires the
Intel feature `vmx`, whatever the host's processor. Off removes the line, and the guest
still has the feature, because every Wisp VM has the host's CPU passed through and that
brings it along.

`docs/specs/VM-MANAGEMENT.md` on this branch says the product as it will be
(`git diff main -- docs/specs`).

## What changes

- **The setting is written either way**, as the host processor's own feature: `vmx` on an
  Intel host, `svm` on an AMD one. On requires it, off disables it. No VM is asked for
  the other maker's feature.
- **A create writes it**, off unless the request or the profile says on, so a new VM's
  guest has no virtualization feature until it is switched on.
- **An edit of the setting changes that line alone**, and an edit of anything else leaves
  it as it is.
- **Reading a VM**: on when the feature is required; off when it is disabled. A VM whose
  definition names neither reads as on when it has the host's CPU (`host-passthrough`)
  and as off otherwise.
- **Existing VMs, at the update** (a state migration): a VM with the host's CPU and no
  line gets the line that disables the feature, since its page has shown off all along.
  A VM that requires the other maker's feature gets the host's in its place. A VM that
  requires the host's feature is left as it is. The change reaches a running guest at its
  next stop and start, and the update marks no VM as needing a restart for it.
- **A restore changes nothing of this**: a backup's definition comes back as it was, as
  `BACKUPS.md` says of every setting. One made before this change has no line and so
  reads as on, which is what its guest has.
- **`host-model` counts as the host's CPU**, in the read and in the migration: libvirt
  builds it from the host's processor, the feature included.
- **The migration never fails an update over one VM.** A VM libvirt refuses to define
  back (a host that has lost KVM, a machine type a QEMU upgrade removed) is logged and
  left as it is, and so is every VM on a host whose processor maker libvirt does not
  name. It still fails when libvirt cannot be reached or a VM cannot be read.
- **On a host whose maker libvirt does not name**, a create writes no line and works as
  before, and an edit of this setting is refused, saying why.

## Not in this work

- A host whose KVM has nesting turned off: the switch is not checked against it.
- VMs with a named CPU model, beyond what the rules above say of them.

## Verification

Unit tests cover the line written for each maker's processor, the read in its four cases,
and the migration's three cases. On tini.local (an Intel host), with the branch deployed
by `scripts/push.sh user@host /opt/wisp`:

- A `linux` VM from the Ubuntu cloud image in tini's library, created with the setting
  off: in the guest `/proc/cpuinfo` has no `vmx` and there is no `/dev/kvm`. Switched on
  and started again: the guest has both. Switched off again: neither.
- An edit of the cores leaves the line as it was, in both positions.
- The migration: VMs defined as the earlier build made them (one with no line, one that
  requires `vmx`, one that requires `svm`) come out as the brief says when the branch's
  build is installed over them, and the one with no line reads as off.

An AMD host is not available: say so in the report, and what stands in for it.

On tini: throwaway VMs only, under names that begin `t-`, removed with their disks when
done. The VMs already there and the library's files are not touched, and nothing is
downloaded. API tokens and sessions made for the checks are ended.
