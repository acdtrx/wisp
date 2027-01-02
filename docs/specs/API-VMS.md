# API: virtual machines

What the VM routes promise beyond their schemas. The routes, their fields and access
levels are in `routes/vms.js` and `routes/cloudinit.js`; the contracts every route shares
are in [API.md](API.md), and what each command does to the VM in
[VM-MANAGEMENT.md](VM-MANAGEMENT.md).

## Reading VMs

- The list's rows are the `vms` topic's. A row has no section: the `sections` topic
  carries it.
- `state` and `stateCode` are libvirt's: `nostate` 0, `running` 1, `blocked` 2, `paused`
  3, `shutdown` 4 (shutting down), `shutoff` 5, `crashed` 6, `pmsuspended` 7. Any other
  code reads `unknown`. Only `shutoff` is off
  ([VM-MANAGEMENT.md](VM-MANAGEMENT.md#states)).
- `startedAt` is when QEMU started, in epoch milliseconds, and `null` while the VM is off.
- `staleBinary` says the QEMU binary was replaced on disk after this VM's QEMU started: a
  stop and a start runs the new one.
- `pendingRestart` is `{ since }` while a saved change waits for a stop and a start
  ([VM-MANAGEMENT.md](VM-MANAGEMENT.md#restart-required-flag)).
- The detail is the saved definition, also while the VM runs. `GET …/xml` gives a running
  VM's live definition.
- A disk's `sizeGiB` is its virtual size, rounded, and is left out when the image cannot
  be read.
- **`guestNetwork`** is the guest agent's answer: the guest's primary address and its own
  name. Both are `null` while the VM is off, without the agent, or when the guest does not
  answer, which never fails the read. The answer may be 30 s old. A read waits at most 2 s
  for the guest; a later answer is kept for the next read.

## Commands

- Create, start, stop, force stop, delete and backup are jobs. The others are done when
  they answer, except a reboot: its answer says the request was sent. A job's result is `{
  name }`, and a backup's `{ timestamp }`.
- A start takes a VM that is shut off. One that is on is refused in the request with
  `VM_ALREADY_RUNNING`, and for a paused VM the message says to resume it.
- What refuses a command (the name taken, the lock held, the wrong state) answers the
  request, before any job exists. What a create finds inside an image fails its job.
- A create reports its steps: `validating`, `copying` with a `percent`, `resizing`,
  `creating-disk`, `cloudinit`, `defining`.
- **A create makes a disk unless told not to**: without `disk`, or without its `type`, the
  VM gets a new one, of 32 GB when no size is given. `disk: { "type": "none" }` leaves it
  out. `disk2` is the opposite: without a `type` it is ignored. The disks made take `sda`
  and `sdb` in order, so `disk2` is `sda` only when `disk` is `none`. A disk that names no
  `bus` takes its profile's, the one made without `disk` too.
- **No request names a machine or a CPU model**: every VM is made on Q35 with the host's
  CPU ([VM-MANAGEMENT.md](VM-MANAGEMENT.md#creation)). `machineType`, `cpuMode` and
  `cpuModel` are in a VM's answer alone, as libvirt holds them; `cpuModel` is the named
  model of a `custom` mode, and `null` otherwise.
- Disk and ISO paths are absolute, or relative to the image library.
- A `PATCH` holds the fields that change. `nics` is the whole list, and `iconId: null`
  returns to the default icon. A `bridge` adapter sent without `source` joins the default
  bridge, and an adapter sent without `model` is VirtIO, both as at create.
- A new disk is asked for by `sizeGB` and an existing image by `path`: exactly one of the
  two.
- A delete takes the disks only with `deleteDisks=true`.

### Values no schema lists

The schema takes any string for these. What becomes of another value:

| Field | Values | Another value |
|---|---|---|
| `osType` | `Linux`, `Windows` | Taken as `Linux` silently: `windows` gets no Windows tuning |
| `firmware` (create) | `uefi`, `uefi-secure`, `bios` | Makes a BIOS VM, silently |
| `bootOrder` | `hd`, `cdrom`, `network` | At create it silently becomes `network`; in a `PATCH` it goes to libvirt |
| `bus` of a create's disk | `virtio`, `scsi`, `sata`, `ide` | Goes to libvirt |
| `type` of an adapter | `bridge`, `network` | Goes to libvirt |
| `model` of an adapter | `virtio`, or another model QEMU has | Goes to libvirt |

What libvirt refuses fails the create's job, or the `PATCH`, with `LIBVIRT_ERROR`.

## Stats stream

`GET /api/vms/:name/stats` sends one event every 5 s:

```json
{
  "state": "running",
  "active": true,
  "cpu": { "percent": 18.5 },
  "disk": { "readMBs": 0.2, "writeMBs": 1.4 },
  "net": { "rxMBs": 0.1, "txMBs": 0.8 },
  "uptime": 15780000,
  "guestIp": "192.168.1.10",
  "guestHostname": "myvm",
  "guestAgent": { "connected": true },
  "staleBinary": false
}
```

- `uptime` is in milliseconds.
- The percentage and the rates are measured between two samples, so they are `null` in the
  first one after the VM or Wisp starts, and in the first after a pause in watching.
- `guestAgent` is there for a VM with the agent's channel, and the guest's address and
  name once the agent gave them.
- For a VM that is off, `active` is `false`, `cpu`, `disk`, `net` and `uptime` are `null`,
  and `staleBinary` is `false`.
- A sample that fails sends the [error body](ERROR-HANDLING.md), and the stream goes on.

## First boot setup

- `GET …/cloudinit` answers `{ "enabled": false }` alone when nothing is stored, and
  otherwise the stored setup, one that is switched off included. `password` reads `"set"`
  or empty.
- `PUT` with `enabled` true or left out saves the setup, with `enabled: false` it switches
  it off, and `DELETE` removes it:
  [CLOUD-INIT.md](CLOUD-INIT.md#saving-switching-off-removing).
- **A `PUT` that saves replaces the stored setup whole.** A password sent as `"set"` keeps
  the stored one; an empty one, or none, removes it.
- Setup for a VM whose profile has none is refused with `INVALID_REQUEST`, at create too.
