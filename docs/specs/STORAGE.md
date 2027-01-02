# Storage

The host mounts Wisp manages: SMB shares, and removable drives adopted by their UUID. Both
are entries of `settings.mounts`, mounted through one helper; their fields and forms are
in `backend/src/lib/configSchema.js`, their routes in [API-HOST.md](API-HOST.md).

## Data model

- **A mount point is strictly under `/mnt/wisp/`**, stored in canonical form, and no two
  mounts share one.
- A share is stored as `//host/share` or `//host/share/folder`; one typed the Windows way,
  or with a trailing slash, is brought to that form.
- An SMB user name or password with a comma or a line break is refused when the share is
  mounted.
- A drive is known by its filesystem's UUID. An `ntfs3` drive is always read-only, and its
  `readOnly` reads true.
- `autoMount`, on by default, mounts a share at the start and a drive when it is there.

## Detected drives

- The list holds every block device with a filesystem, one Wisp cannot adopt included.
  Encrypted, RAID, LVM and ZFS members and swap are left out. Wisp adopts ext4, btrfs,
  vfat, exfat and ntfs3. A new UUID on a device (a reformat) is a change.
- `mountedAt` is the mount point under `/mnt/wisp` when there is one, else the first.
- A drive is adopted by saving a mount with its UUID. The form starts from the device,
  with the mount point `/mnt/wisp/disk-<start of the UUID>`, so two drives never meet.
- An adopted drive with `autoMount` on mounts each time it is plugged in. Any adopted
  drive pulled while mounted is detached lazily.

## Privileged helper

`wisp-mount` is the one way Wisp mounts anything. Its calls and options are in the script;
the rules it keeps:

- **It takes arguments and checks each one**, so nothing a share or a disk carries adds a
  mount option. The owner of a mount is the user sudo ran it for.
- **It acts only on canonical paths strictly under `/mnt/wisp/`, with no symbolic link on
  the way.** The deploy user can write in that tree, so the checks trust nothing in it.
- Unmounting and removing a mount point never look at the last part of the path: a `stat`
  on a dead share blocks until the server times out. It unmounts only what the kernel's
  table lists.
- Credentials reach it in an owner-only file, deleted once it returns, never as arguments.
  A share without a password still gives an empty one, so `mount.cifs` never asks on a
  missing terminal.
- Every mount is `nosuid,nodev`; programs may run, because containers run what is there. A
  filesystem without owners gives its files to the deploy user.
- **Choosing a share as the backup mount makes it owner-only** (`0700`, files `0600`) from
  its next mount on, because backups hold secrets
  ([BACKUPS.md](BACKUPS.md#backup-file-modes)). Any other share has `mount.cifs`'s
  default, `0755`. A container that uses the backup share still reads it as the deploy
  user or as root, but a process in it that switched to another user no longer can.

NTFS uses the kernel's `ntfs3`; `ntfs-3g` stays off the host.

## Mount table

Every question of what is mounted where goes through one reader of `/proc/self/mounts`,
the table the helper checks too, so both mean the same by "mounted".

- **Mounted means a mount at exactly that path.** With only `/mnt` mounted, a share's path
  reads as not mounted, so nothing is written into the empty folder below it.
- Mounts stacked on one path stay separate; the last one is the visible one.

## At the start

Before the server listens:

- Every mount strictly under `/mnt/wisp/` that no setting names is detached. `/mnt/wisp`
  itself may be the host's mount and is left.
- Shares that mount by themselves, and drives that are present, are mounted. A failure is
  logged and the start goes on.

Every 5 minutes a share that should be mounted and is not is tried again, so one whose
server came up later arrives. A drive waits for its insertion.

## What uses a mount

- A backup destination: `backupMountId` names one mount, a share or a drive
  ([BACKUPS.md](BACKUPS.md#destinations)). A read-only drive, which every `ntfs3` one is,
  is refused as one (`INVALID_SETTINGS`), and the drive that is one cannot be made
  read-only (`MOUNT_INVALID`).
- A container's mount, by `sourceId` and a folder in it
  ([CONTAINERS-CONFIG.md](CONTAINERS-CONFIG.md)).

A mount that a container names is not deleted: `MOUNT_IN_USE`, naming the containers. When
Wisp cannot read them it refuses too, with that read's error.

## Timeouts

`wisp-mount` bounds each command it runs, and the backend's bound on the helper is above
the helper's worst case, so a hung mount is ended by the helper that made it. The numbers
are in the script, `smbMount.js` and `diskMount.js`, and change together. An unmount can
outlast a request, which is why it and a mount's delete are jobs. A disk conversion has no
total bound: it is stopped once it makes no progress (`diskOps.js`).
