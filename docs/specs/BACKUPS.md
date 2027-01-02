# Backups

Full copies of a VM or a container on local storage or on one mount, and what a restore
makes of them. The routes and their bodies are `routes/backups.js`; the manifests are
written by `vmManagerBackup.js` and `containerManagerBackup.js`.

## What a backup is

- A folder of its own: `<destination>/vms/<vm>/<timestamp>/` or
  `<destination>/containers/<name>/<timestamp>/`, under the name the workload had when
  the backup was taken. The timestamp is UTC, `YYYY-MM-DDTHH-mm-ss`.
- **A backup belongs to a workload by its id**, which the manifest records: a VM's UUID, a
  container's `uuid`. A rename keeps the id, so a renamed workload keeps its backups where
  they are, and its next ones go under its new name. A workload made later under the
  earlier name has an id of its own, and none of them.
- A backup whose manifest records no id belongs to the workload that has its folder's
  name.
- A container whose `container.json` cannot be read owns no backup until it is repaired:
  its backups are listed as nobody's, and can be restored as new, under its own name once
  it is deleted. It cannot be backed up, and no restore goes over it. The Backups page
  says of their card that the container's record is unreadable, not that it is deleted.
- **The manifest makes it complete.** `manifest.json` is written last; a folder without
  one is an interrupted backup, neither listed nor restorable.
- **A listed VM backup is not always restorable**: a restore takes only one whose
  definition carries a Wisp profile and whose manifest names the VM and its directory,
  and refuses any other with `BACKUP_INVALID`.
- **A VM's** holds the libvirt definition (`domain.xml`), each disk gzipped, `VARS.fd`
  with UEFI and `cloud-init.json` when the VM has one.
- **A container's** holds `data.tar.gz`: the container's directory, so its
  `container.json`, the data of its Local mounts with its owners, and its run logs. The
  top-level entry is the container's name.
- A client names a backup by destination id, the name of its folder and timestamp. The
  path stays on the server.

### Backup file modes

- A backup is owner-only, folder and files, because it holds secrets: a container's secret
  values and files in plaintext, a guest's disks, the cloud-init password hash. The modes
  are set at creation, so no file is ever wider while it is written.
- On a destination without Unix modes the mount options decide, so the backup mount's SMB
  share is mounted owner-only ([STORAGE.md](STORAGE.md)); a share already mounted when it
  is chosen gets that at its next mount. On the NAS, the share's own access control
  protects the backup.

### Disks on a backing chain

- Every disk in a backup stands alone. A disk that is an overlay (a snapshot made outside
  Wisp, an image on a shared base) is flattened: the copy holds what the VM sees now,
  under the chain base's file name, and the saved definition names it as a plain qcow2.
- Flattening briefly needs the disk's allocated size free at the destination, on top of
  the compressed copy. It writes nothing in the VM's directory.
- Two disks that would take the same file name fail the backup.

### Cloud-init seed ISO

- The seed ISO is not in the backup: it is derived from `cloud-init.json`, and after the
  first boot Wisp's user can no longer read it. A restore builds it again, with the stored
  password hash.
- The rebuilt ISO has a new `instance-id`, so cloud-init runs its once-per-instance
  modules at the restored VM's first boot: user, password, SSH keys, packages, and new SSH
  host keys.

### What a backup leaves out

- **A VM's TPM state**, which libvirt keeps outside the VM's directory by the VM's UUID. A
  restored VM has an empty TPM: BitLocker asks for its recovery key, and Windows Hello and
  TPM-backed keys are set up again.
- **libvirt's record of snapshots made outside Wisp.** Snapshots inside a qcow2 travel
  with a disk that is copied as it is; a flattened disk holds the current state alone.
- **What lives in the settings**: a container's sidebar section, and the host mounts its
  Storage mounts name.
- **A container's root filesystem**, which is ephemeral
  ([CONTAINERS.md](CONTAINERS.md#ephemeral-rootfs)), and the data of its Storage mounts.
- **A container's image**, which the backup only names. A `localhost/` image comes from no
  registry, so keep its archive or a way to build it.

## Destinations

- The local folder (`backupLocalPath`, id `local`) and at most one configured mount
  (`backupMountId`), an SMB share or an adopted drive.
- An SMB share or an adopted drive that is not mounted is mounted by the backup. One that
  cannot be, a drive that is away included, is `BACKUP_MOUNT_FAILED`, answered by the
  request: no job starts.
- A destination's folder that is missing or not writable, a drive mounted read-only
  included, fails the job (`BACKUP_DEST_NOT_WRITABLE` or `BACKUP_DEST_NOT_FOUND`), which is
  recorded as a failed attempt.
- A listing covers the destinations usable now: an unmounted mount is left out.
- A UEFI VM's `VARS.fd` passes through the `wisp-nvram` helper, which works under
  `/var/lib/wisp/` and `/mnt/wisp/` only. With `vmsPath` or the destination elsewhere,
  such a VM can be neither backed up nor restored.

## Taking a backup

- **One orchestration** (`workloadBackup.js`) runs every backup: manual, scheduled, and
  the safety backup before a restore in place. It resolves the destinations under the
  workload's lock, writes one backup per destination in turn, and records the attempt
  before the job ends.
- A busy or missing workload, a VM that is not stopped, an unknown destination and a share
  that cannot be mounted are refused in the request: no job, no attempt recorded.
- A failure removes the folder it was writing and fails the job. Destinations already
  finished keep their backup.
- **A VM** is backed up stopped.
- **A container** is backed up in any settled state. A running one is paused while its
  directory is archived, so the copy is what a power cut would leave; it keeps its memory
  and connections, and clients see a stall. One that was paused already stays paused.
- A backend that dies during the archive leaves the container paused; the next start
  resumes it ([CONTAINERS-LIFECYCLE.md](CONTAINERS-LIFECYCLE.md)).

## Backup attempt status

- Failed backups leave nothing on disk, so the outcome of each workload's last attempt is
  kept in the install's `config/backup-status.json`: when, its origin, its destinations,
  and the backup's timestamp or the failure's [error
  body](ERROR-HANDLING.md#the-error-body).
- It holds the last outcome only, and is safe to delete.
- A record follows its workload: a rename moves it, a delete drops it.
- Clients get it on the [`backups` topic](API.md#backups-topic-payload).

## Scheduled backups

- Once a day, at the host's local time, every container with `autoBackup` on is backed up,
  one after another. The settings are `backupSchedule`'s
  ([CONFIGURATION.md](CONFIGURATION.md#application-config-configwisp-configjson)).
- A time that passes while Wisp is down or the schedule is off is skipped, with no
  catch-up.
- A container that is busy, broken or gone is skipped. A backup that fails is logged and the run
  goes on. A share or a drive that cannot be mounted is left out of the run, which
  goes on with the other destinations, and ends when none is left.
- **Retention** follows each finished destination, per container, over the backups that
  belong to it, under whatever name they were taken. It keeps the newest
  scheduled backup of each of the last `retainDays` days, then the newest of each of the
  `retainWeeks` most recent ISO weeks that have one, so a gap in the schedule never costs
  the last old backups. Days and weeks are UTC.
- Retention deletes only backups whose manifest says `scheduled`. A manual backup stays
  until someone deletes it.

## Restoring

**A backup is untrusted input**: whoever can write to a destination can edit it. A restore
checks it before anything it holds is used, and refuses what fails with `BACKUP_INVALID`,
naming the rule.

**A VM, as a new VM.** To roll a VM back, restore its backup under a new name and delete
the old one. Deleting a VM removes its TPM state for good, so when the guest relies on it
(BitLocker), have its recovery key first.

- The new VM has its own name, UUID and MAC addresses. The rest of its definition comes
  back as it was, settings Wisp does not model included: the definition is checked against
  an allowlist (`vmManagerRestoreCheck.js`), never rebuilt.
- The allowlist admits what a Wisp VM can hold. A definition that names host files outside
  the allowed places, extends QEMU's command line, or passes through a device other than
  USB by vendor and product id is refused.
- Every disk lands in the new VM's directory, and is then checked like a library image
  ([VM-MANAGEMENT.md](VM-MANAGEMENT.md#untrusted-images)).
- A restore writes only into a directory it made, and removes it on any failure.
- Paths are rewritten from the VM's directory at backup time (`vmBasePath` in the
  manifest), or from `vmsPath` and the backed-up name. When the whole VM folder has moved
  and neither matches, the operator corrects `vmBasePath` in the manifest.

**A container, as a new container.**

- It gets its own `uuid` and MAC, and a DHCP lease of its own, which follows the new name
  ([CONTAINERS-NETWORK.md](CONTAINERS-NETWORK.md#networking)). Its mounts and devices pass
  the validators a create uses.
- A missing image is pulled, and the container takes the image its reference names now,
  whatever digest the backup recorded. A `localhost/` image is never pulled: when this
  host does not hold it, the restore fails with `CONTAINER_IMAGE_NOT_FOUND`.
- A Storage mount whose host mount is not configured here is kept, and shows as a failed
  start until its row is changed.
- App settings come back as they were, so a value made from the old name still says the
  old name.

**A container, in place**, over the container the backup belongs to, which must exist and
be stopped. The request names the backup and, as `container`, the container to go over: a
manifest edited after the operator confirmed cannot send the restore to another.

- By default it first takes a backup of the current state to the same destination. When
  that fails, the container is untouched.
- A backup that does not belong to that container is `BACKUP_INVALID`, and so is one with
  no id whose manifest does not name it: both refuse the request. An archive whose
  top-level folder is not the name in its manifest is the job's error, before the
  container's directory is touched.
- The archive is extracted and checked before the live directory is swapped for it; a swap
  that fails puts the old one back.
- The archived `container.json` replaces the live one whole, the MAC included, so later
  config edits go. The name stays, and the DHCP lease with it, and so does the live
  `uuid`.
- A backup taken under an earlier name is restored the same way, and an app setting made
  from that name still says it.
- An image that is missing and cannot be had after the swap fails the job and leaves the
  restored data in place; a later start or restore completes it.

## Deleting

Deleting a backup removes its folder, and the workload's folder with its last backup. The
managers refuse a target outside every destination, or one that is a destination's root or
its `vms` or `containers` folder, whatever the route checked.

## API

What the backup routes promise beyond their schemas. What every route shares:
[API.md](API.md). These are jobs; the lists and the deletes answer at once.

| Route | Job kind | Result |
|---|---|---|
| `POST /api/vms/:name/backup` | `vm-backup` | `{ timestamp }` |
| `POST /api/containers/:name/backup` | `container-backup` | `{ timestamp }` |
| `POST /api/backups/restore` | `vm-restore` | `{ name }` |
| `POST /api/container-backups/restore` | `container-restore-new` | `{ name, sourceName, image }`: `sourceName` is the name in the manifest |
| `POST /api/container-backups/restore-in-place` | `container-restore` | `{ name, image }` |

- Each backup in a list says which workload it belongs to: `workload` is that workload's
  name now, or `null` when none does. `vmName` and `name` are the folder's name. A list
  takes no filter. The VM list answers its manager's error while libvirt is not connected,
  since it cannot then say whose a backup is; the container list reads the containers'
  records, and needs no containerd.
- A backup without `destinationIds` goes to `local`. With several, `timestamp` is the last
  one's.
- With several destinations each has an equal slice of the job's percentage, its label
  prefixes the progress text and the error, and its end is the step `destination-done`,
  which is not the job's end.
- An unknown destination is `BACKUP_DEST_UNKNOWN` for a backup and a restore in place, and
  `BACKUP_INVALID` for a restore as new and a delete.
- A restore as new holds the new name's lock and has it as the job's subject. The request
  checks that the name is free and the manifest is sound, and for a VM the definition too;
  a disk copy or a container's archive that proves bad is the job's error.
- The steps of a safety backup start with `safety-` and fill the first 45% of the job.

## Per-VM operation lock

- **Every command that changes a VM's state, definition or files excludes every other on
  that VM**, in any VM state: a hot-plug changes the persistent definition too. The second
  is refused with `VM_BUSY`, never queued. Containers have the same rule
  ([CONTAINERS-LIFECYCLE.md](CONTAINERS-LIFECYCLE.md#per-container-operation-lock)).
- An instant command holds the lock for its call. A job's hold, and how a client knows a
  VM is busy: [API.md](API.md#background-jobs).
- **A stop holds it only while its request is sent**, then waits for the guest without it,
  so a force stop is accepted meanwhile. Reboot, suspend and resume hold it for their
  request.
- A create and a restore hold the new name's lock; a rename holds both names'.
- The job starter takes it for a job and the command's own function for an instant
  command; no route does.

## Timeouts

No backup or restore has a total bound, since it takes as long as the data is big. Each
copy is stopped when it makes no progress for some minutes, and the job fails naming the
stall. The bounds are constants beside each copy, shortest for a container's archive,
which keeps the container paused.
