# Host monitoring

What the host's figures mean, what its hardware page holds, and how OS updates work. The
payload of the live figures and when each is `null`: [API.md](API.md#stats-topic-payload).
The hardware's fields are the schema's (`backend/src/routes/host.js`).

## Host Stats

- They are read from `/proc` and `/sys`, by Wisp alone. Rates and percentages are between
  two reads: the stream's, 5 s apart, or a one-off request's own two. A read from before
  a pause in watching, a minute and a half with no read, is not used: the first figures
  after one have no rates, as the first after Wisp's start have none.
- **Memory in use** is the total less what is available, so caches do not count.
- **CPU temperature** is the package sensor's, before a generic ACPI one.
- **CPU power** is Intel's RAPL only. Its files are root's, so setup adds a udev rule that
  lets the deploy user read them at every boot.
- **Network throughput is traffic over the wire**: the physical NICs only. Bridges, VLANs,
  bonds and guests' interfaces carry bytes a NIC has counted already, and traffic between
  guests on one bridge is not in it; a workload's own stats show that. A bond counts
  through its members.
- **`thermalZones`** lists every readable sensor once: where the kernel shows one in two
  places, its thermal zone is kept. `pciAddress` is the device nearest the sensor, which
  is how the hardware page gives a device its temperature.
- **Allocated vCPUs and memory** are those of running VMs.
- `runningRuns` counts the runs Wisp follows, starting ones included
  ([RUNNERS.md](RUNNERS.md)).
- `rebootRequired` and `rebootReasons` are the distribution's own mark, and the packages
  that set it.
- A sensor that cannot be read is no value, logged once and not at every tick.
- **Each tick asks libvirt one cheap question**, so a libvirtd that stopped is noticed
  while a tab is open, and libvirt's events are taken up again after it restarts. The VM
  list itself is read only when libvirt announces a change or after a failed call.

## VM stats

A VM's figures: [API-VMS.md](API-VMS.md). What keeps their stream cheap:

- A VM that is off costs no libvirt call.
- A running one costs one call a tick, without the memory balloon's figures, which take a
  round trip to QEMU; so the stream carries no memory use.

## Hardware

`GET /api/host/hardware`, read from files; RAM and SMART go through the helpers
`wisp-dmidecode` and `wisp-smartctl` ([DEPLOYMENT.md](DEPLOYMENT.md), The helpers).

- **`smart.overall`** is `healthy` or `failing`, the disk's own verdict; `warning`, when
  it gives none and an NVMe disk raises a critical warning; `sleeping`; or `unknown`, also
  for a disk whose SMART cannot be read, with the reason in `error`.
- **Reading SMART never wakes a disk**: one that is spun down is `sleeping`.
- **Filesystems are the host's own**: pseudo filesystems, network namespaces, containerd's
  mounts and network shares are left out. A share is left out because asking about one
  that stopped answering blocks for good; its state is on the Storage card. Sizes follow
  `df`, so used and available can be less than the total.
- RAM modules: an empty list means the firmware lists none (a VM, usually). A failed read
  is `null` with the reason in `memoryError`. Slots are numbered in order.
- Names of PCI devices come from the system's `pci.ids`, with the hex ids when it is
  missing.
- A NIC's `state` is the kernel's `operstate` (`up`, `down`, `dormant` and so on), or
  `unknown`. One whose speed the kernel does not know has none.

## OS Updates

`wisp-os-update` runs apt; the routes are in [API-HOST.md](API-HOST.md).

- **A check** refreshes the index and simulates the upgrade, so the count and the list are
  what the upgrade will do. It runs 30 s after the start, then hourly, and by request; all
  of them are one shared job.
- **An upgrade** is a full one (`dist-upgrade`): packages held back for a dependency,
  kernels among them, are applied.
- **Nothing in it asks.** The helper sets the environment for that itself, since sudo
  drops the caller's. A configuration file changed on the host is kept, with the package's
  version beside it; an unchanged one is updated.
- Services an upgrade touches are restarted by the distribution, `wisp.service` among
  them: the upgrade job can then end in an error while Wisp comes back on the new
  packages.
- **One package operation at a time.** A check joins the one that runs, and is refused
  with `UPDATE_BUSY` during an upgrade. An upgrade is refused with it while either runs.
  Both fail with it while another process holds apt's lock: the helper exits 75 for it.
- The count and the list are in memory only: they are gone after a restart until the first
  check, and an upgrade empties them. `pendingUpdates` is `0` when nothing is known too:
  `updatesLastChecked` is `null` then, which tells unknown from none.
- The helper bounds each of its steps, and the backend's own bound sits above them, so a
  step that hangs is ended by the helper that holds the lock and is never orphaned. A
  bound added on either side keeps that order. The numbers are in `wisp-os-update` and
  `osUpdates.js`. An upgrade has no total bound: it is stopped after a quarter of an hour
  without output.
