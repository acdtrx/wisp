# Containers — configuration

What a container's record holds and what follows from changing it. The fields and their
types are the schema's (`routes/containers.js`); this file holds what a value must be
beyond its type, and what the schema does not show.

## The record

- `container.json` in the container's directory is the source of truth for a container.
  The directory and the file are owner-only, because the file holds secret env values in
  plaintext; every write sets the mode, and a restore sets it on the restored directory
  whatever the archive recorded. What is under `files/` keeps its own modes: the container
  reads and writes there.
- Every reader goes through the manager's one read, which tells a missing file, an
  unreadable one and a malformed one apart. Every write is atomic and uses the temp-file
  suffix the boot cleanup sweeps. Code outside containerManager changes the file through
  the manager's exports.
- `uuid` is the container's identity: made at create and at a restore as new, kept by a
  rename and a restore in place. Clients follow a rename by it.
- The server owns `uuid`, `createdAt`, `imageDigest`, `imagePulledAt`, `pendingRestart`,
  `network.ip` and `network.ip6`. `updateAvailable` and `scheduledRestart` are worked out
  at each read and live only in responses.
- `cpuLimit` is in cores: `1.5` is one and a half. A memory limit is a limit on RAM: a
  container uses no swap, with a limit or without one.
- **`command` replaces the image's entrypoint and cmd together**, unlike Docker's, which
  keeps the entrypoint. `null` or an empty list runs the image's own.
- `command` is the process argv, stored as sent. The UI edits it as one shell-quoted line,
  and formatting then parsing returns every argv unchanged, so a command set through the
  API survives a UI edit. Only the quoting is a shell's: the argv runs as it is.

## Runs and logs

- Each task start is a run: one log file and one sidecar with its times, exit code and
  image digest. The newest runs are kept and older ones go when a new run is allocated.
- The current run is the one whose sidecar has no end time. It is read from disk each
  time, so a container mid-run looks the same after a backend restart.
- Whoever ends a task writes the end time and the exit code together; the end time is the
  moment the process ended. The run of a task that exits by itself is closed under the
  container's operation lock, as soon as it is free, and only while no newer task runs.
  One that ended unseen, while Wisp was down or had lost containerd, is closed when
  containerd next answers, with the end and the exit code containerd holds. It holds none
  after its own restart or the host's: the run's end is then the moment it is closed, and
  its exit code is unknown.
- The log stream delivers every line of a run once, in order: the history, then the tail
  from the byte where the history ended. A line reaches the client when it is complete,
  once it has grown past 64 KiB, or, for a last line without a newline, when the run ends.
  Blank lines are left out.

## Network

How a container gets its address is in
[CONTAINERS-NETWORK.md](CONTAINERS-NETWORK.md#networking).

- The MAC is assigned at create, stored, and given to the CNI plugin at every start. One
  that is set is six pairs of hex digits with colons between them, stored in lowercase.
- The MAC and the bridge change while the container is stopped. The addresses are written
  by the backend from what the network gave.

## Mounts

- A mount is Local (its data under `files/<name>`), Storage (a sub-path of a host mount in
  `settings.mounts`, [STORAGE.md](STORAGE.md)) or tmpfs (memory only, gone at each stop).
  Names and container paths are unique within a container.
- **What an entry may hold** (`containerManagerMounts.js`): `name` is one path segment
  without a leading dot or a `..`, and `containerPath` is absolute. `sourceId`, with a
  relative `subPath`, is for a directory only, and `secret` for a file only. A tmpfs has a
  `sizeMiB` up to 2048, 64 by default, and is refused with a `sourceId`, a `subPath`,
  `readonly`, `secret` or an owner set.
- **A Local mount's data goes with it.** Removing the mount's row, dropping it from a
  `PATCH`'s list, or turning it into a Storage mount deletes `files/<name>`. A rename (the
  row's, or `mountRenames`) moves the data with the name.
- A save of the whole list in the manager (`updateContainerConfig`) deletes nothing: it
  reports what was dropped, and its caller deletes it, because an app's save can still be
  rolled back ([CUSTOM-APPS.md](CUSTOM-APPS.md#live-reload)).
- Storage data stays where it is through every removal, the container's delete included:
  it is the user's, outside the container directory.
- A save creates the backing file or folder of each new Local mount, so a new row is
  usable at once. A Storage mount's sub-path is made at the start.
- **A start binds what it resolved.** Bind sources are checked early in a start, then
  resolved again immediately before the task is created, each against its root, and the
  OCI spec carries the resolved path. A Storage source must be mounted at both moments. A
  missing sub-path is created component by component from the resolved root.
- A zip upload lists and checks every path of the archive before it extracts anything.

## Running as root

- With `runAsRoot`, every Local mount carries an idmap of size 1: the mount's
  `containerOwnerUid`/`Gid` inside the container is the deploy user on disk, so the
  backend manages those files as itself. Exactly that one in-container user writes through
  the mount; a container that writes as two users to one path takes two mounts.
- In the OCI mount idmap, `containerID` is the uid on disk and `hostID` the uid the
  container sees: the reverse of the user-namespace mappings of the same names.
- Storage mounts carry no idmap.
- The idmap shifts ownership on disk only: the process is the host's root. It needs runc
  1.2 or later.

## Devices

- An entry is `{ type: "gpu", device }`, its `device` a render node,
  `/dev/dri/renderD<N>`, and a container has at most one. Intel and AMD GPUs work; an
  NVIDIA one does not, since it needs a toolkit of its own.
- A device entry gives the container the host's existing device node; the host's driver
  keeps the device, and several containers and the host share it.
- The container gets the node, the device-cgroup rule that allows it, and the host's
  `render` group (`video` on a host without one), whose id is read at every start.
- A start validates the entry again, because `container.json` can arrive from a backup,
  and fails when the device is absent. The entry stays, so a lost GPU shows as a failed
  start.

## mDNS services

- A service's `type` is `_<name>._tcp` or `_<name>._udp`, the name in lowercase letters,
  digits and hyphens (`lib/mdns/serviceTypes.js`). A TXT key has no `=`.
- Services change through their row routes, live on a running container. Adding and
  editing one needs Local DNS on; removing one does not.
- They are published under `<name>.local` once the task has started and its address is
  known, from the record as it is then. They are withdrawn before the address is freed,
  and at a task's own exit while that task is still the newest.
- Publication is best-effort: without avahi the registrations are held and made when it
  appears.

## Secrets

- A secret env value is stored like any other, since the process needs it, and every read
  answers `{ value: null, secret: true, isSet }` in its place. Env changes arrive as the
  `envPatch` delta. Turning `secret` off without a new value clears the stored one.
- A secret file mount's content is write-only for every caller, the backend's own code
  included: the manager's content read refuses it. Reads carry `secret`, `isSet` and
  `sizeBytes`.
- A mount is secret when its stored flag says so or its app module declares it.
- Un-marking a mount empties its file before the config is written. A secret file is mode
  `0600`, set before its content is written.
- The flag is outside the OCI spec: changing it alone asks for no restart.

## Changes that need a restart

- A save writes `container.json` and leaves the running task as it is.
- What a task takes at its creation (image, command, limits, env, mounts, devices,
  network, root) reaches it at its next start. A field of that kind added to the record is
  added to `restartSignature`.
- **One rule decides.** Those fields are compared before and after the write, normalized,
  without a mount's `secret` and the server's addresses; the flag is set when they differ
  and the container is on. The config save, the mount rows and the start's settle all use
  it, so re-sending a current value flags nothing.
- The flag is `pendingRestart: { since }`. It is in force until a task starts after
  `since`, so a container stopped with a change waiting keeps it. A read reports a flag in
  force and leaves the file as it is.
- Every task start, whoever asks for it, passes through one place that drops a flag the
  new task postdates and sets a fresh one when a field was saved while the task was
  starting.
- An app's save adds its own reasons, about reloading the running app
  ([CUSTOM-APPS.md](CUSTOM-APPS.md#live-reload)).
- `setContainerPendingRestart` is the manager's setter for code that changes a container
  some other way: `containerApps` and the state migrations.
