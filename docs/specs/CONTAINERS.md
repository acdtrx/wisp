# Containers

Wisp runs OCI containers on containerd, beside the VMs and in the same list. A container
is a small machine on the LAN: it has its own address and its own `.local` name, and no
port is published. This file holds what its parts share:

- [CONTAINERS-CONFIG.md](CONTAINERS-CONFIG.md): a container's record, and which changes
  need a restart.
- [CONTAINERS-LIFECYCLE.md](CONTAINERS-LIFECYCLE.md): create to delete, the restart
  policy, the operation lock, and the backend's start.
- [CONTAINERS-IMAGES.md](CONTAINERS-IMAGES.md): how images are named, pulled, uploaded and
  updated.
- [CONTAINERS-NETWORK.md](CONTAINERS-NETWORK.md): addresses, and publishing and resolving
  `.local` names.
- [CUSTOM-APPS.md](CUSTOM-APPS.md): containers made from an app Wisp knows.
- [API-CONTAINERS.md](API-CONTAINERS.md) and [UI-CONTAINER.md](UI-CONTAINER.md): the
  routes and the page.

## Ephemeral rootfs

A container's writable layer lasts one run. Every start drops it and makes a new one from
the image the library holds for the container's reference.

- What must outlive a stop belongs in a Local or a Storage mount. A package installed or a
  file edited inside a running container is gone at its next start.
- An image update is applied by a restart, and a rename or a backup has no root filesystem
  to carry.

## Name validation

A container's name is its id in containerd, its directory, its network namespace and its
`.local` name.

- It is 1 to 63 letters and digits, with a single `.`, `_` or `-` between them: none at an
  end, no two together. This is containerd's rule for an id, so a name Wisp takes is not
  refused at a create's last step. It is used as sent, never trimmed.
- One schema (`lib/validation.js`) checks it wherever a name arrives: a path, a body, a
  console, an MCP argument. The manager checks it again with a rule of its own, for a
  caller that reaches it without a schema.

## Containerd connection

- Wisp's containers and images are in the `wisp` namespace of containerd 2, reached on its
  socket (`WISP_CONTAINERD_SOCK` names another).
- **The vendored proto files' field numbers must match the installed containerd.** A
  definition from another major version decodes mounts wrongly, and creating a task fails.
- A pull, an image import and a zip extract have no total time limit: each is stopped when
  it makes no progress for some minutes. Waiting for a task to end has none either, and
  every other call has a deadline.

## Lists and state

- **A list that could not be read is an error, never an empty list.** One container whose
  `container.json` cannot be read does not take the list with it: it is listed as
  `broken`, with the reason, and every other container is as it is.
- **A broken container can be deleted, and nothing else.** Its detail and every other
  command answer the error that keeps its record from being read; its runs and their logs
  can still be read. What Wisp does by itself for every container (autostart, the nightly
  backup, certificate delivery, the `.local` names) passes it over with a log line. Its
  process, if it has one, goes on until the delete, which ends it; one that ends by
  itself is not restarted, and its `.local` name is withdrawn while it is broken. A
  record repaired by hand makes it a container again at the next read. A folder with no
  `container.json` is not a container.
- What has to know what every container uses, the removal of a host mount, a bridge or an
  image, is refused while one is broken, and names it.
- A container is on when its task is running or paused. Wisp pauses one only while a
  backup archives it.
- The list is sent when its answer changes: on containerd's events, a write of a
  `container.json`, a scheduled restart and the end of an image check. After a containerd
  that went away or was not there yet, the subscription comes back by itself.

## OCI runtime spec

What a container runs with, built at each start from its record and the image's config
(`containerManagerSpec.js`):

- **The user** is the Wisp deploy user, whatever the image names, so the backend can
  manage the files the container writes in its Local mounts. With `runAsRoot` it is root
  ([CONTAINERS-CONFIG.md](CONTAINERS-CONFIG.md#running-as-root)).
- **Seccomp** is Docker's default profile, vendored unmodified, so an image that runs
  under Docker runs here. A container cannot opt out. The process cannot gain privileges.
- **The network namespace** is joined by the path of the one that was set up. A namespace
  entry without a path would be a new, empty one.
- Which `/etc/resolv.conf` it gets:
  [CONTAINERS-NETWORK.md](CONTAINERS-NETWORK.md#resolution).

## Console and exec

The container page's Console is `/bin/sh` on a terminal in the running container
([CONSOLE.md](CONSOLE.md)). It runs as the user the container's record names. An app's
reload command runs the same way, without a terminal and with one timeout for the whole
run.

- **Exec FIFO I/O.** Wisp and containerd's shim talk through named pipes under
  `<containersPath>/.exec-sessions/`: in the system's temp folder, the service's
  `PrivateTmp` would hide them from containerd.
- **Wisp opens its ends before the exec starts.** The shim opens the others with blocking
  opens, so opening ours afterwards is a deadlock.
- **The pipes are non-blocking and polled by the event loop, not `fs` streams.** A
  blocking read holds a libuv pool thread for as long as a console sits idle, and four
  idle consoles would stall every file, DNS and crypto call of the backend.
- Nothing outlives a session: a shell still alive is killed and waited for before the exec
  is deleted, since the shim refuses to delete a live one, then the pipes go. A socket
  that closes during the setup gets the same.
