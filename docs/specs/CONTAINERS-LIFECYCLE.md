# Containers — lifecycle

Create to delete, the restart policy, the operation lock, and what the backend does for
containers when it starts. The routes: [API-CONTAINERS.md](API-CONTAINERS.md).

## Create and start

- **A create leaves the container stopped**, with its image pulled and no network yet, so
  it can be set up before its first start.
- **A name is taken when a container or a directory has it**, so files kept by a delete
  block it until they are moved or removed. A create never adopts, overwrites or removes a
  directory it did not make. One that fails removes what it made and nothing else.
- **A start is complete or undone.** The network is set up before the task exists, so a
  container without a working network fails to start instead of running unreachable. A
  failure from there on removes the task, the network, the root filesystem and the mDNS
  services.
- **The task runs the config as it was when the start began.** What the start itself
  records (the addresses, the image's digest) is merged into the file as it is by then, so
  an edit saved during the wait for DHCP is kept, and is flagged as needing a restart.
- Starting a paused container resumes it.

## Stop, kill and restart

- A stop sends SIGTERM, then SIGKILL after 10 s. A kill sends SIGKILL at once. A restart
  is a stop and a start, and starts a container that is stopped.
- **On a stopped container whose restart is scheduled, a stop and a kill cancel that
  restart.** With nothing scheduled they are refused.
- **A kill during a stop makes the stop immediate**: it cuts the stop's wait short instead
  of being refused as busy, and the stop, still the only command acting on the task, ends
  as it would.

## Delete

- **A delete stops at the first step that fails, and can be run again.** It passes over
  what is already gone and removes `container.json` last, so a container whose delete
  failed is still listed.
- A DHCP lease that cannot be given back does not stop it: the rest is removed, and the
  job fails with `CONTAINER_DELETE_INCOMPLETE`.
- **Keeping the files** leaves only `files/` in the directory, and nothing when that is
  empty. The container leaves every list.
- A broken container's bridge is not known: its lease is given back on the host's default
  bridge, and the log says so.
- Its `.local` name, its section and its last backup attempt go with it, files kept or
  not.
- A file a container running as root wrote as another user than its mount's owner can be
  left with an owner the backend cannot delete. It is removed on the host.

## Rename

containerd has no rename, so a rename makes the container again under the new name and
moves its directory.

- The container must be stopped. Wisp does not stop it: that would be a restart nobody
  asked for.
- containerd takes the new name before the directory moves, and a failure up to there puts
  the old container back.
- **The identity stays.** `uuid`, the run logs, the section, the last backup attempt and
  the data are the same; the `.local` name becomes the new one's. The old name's URLs and
  streams stop answering, and a client finds the container again by its `uuid`.
- A rename sent with other changes comes first. When the others fail, the rename stands.

## Restart policy

What happens when the container's main process ends by itself, for whatever reason:

| Policy | Exit 0 | Another exit |
|--------|--------|--------------|
| `never` | stays stopped | stays stopped |
| `on-failure` | stays stopped | restarted |
| `unless-stopped` (the default), `always` | restarted | restarted |

- **A container stopped through Wisp stays stopped**, whatever its policy. The exit is
  matched to the stop by process id, so an old task's late exit is not taken for a crash
  of the new one.
- **`always` is the same as `unless-stopped`.** They differ in Docker only at its start,
  and in Wisp only `autostart` starts a container at boot, one stopped by hand included.
  Both names are there because people bring them from Docker.
- The wait before a restart is 1 s and doubles up to 5 min. A run of a minute or more sets
  it back to 1 s.
- While it waits, the container reads as stopped with `scheduledRestart: { attempt, at }`:
  which restart of the crash loop it is, from 1, and the time it is due, in milliseconds
  since the epoch. To end a crash loop, stop it or set the policy to `never`.
- The restart is a normal start. One that finds the container busy, or that fails, is
  tried again after the next wait. A stop, a kill, a start, a delete, a rename or a
  restore cancels it.
- An exit while Wisp is down, or while its connection to containerd is, is not acted on
  afterwards.
- containerd's own restart plugin is not used: it brings a container back without its
  network, its log or a fresh root filesystem.

## Per-container operation lock

One operation at a time changes a container. A second is refused with `CONTAINER_BUSY`,
naming the one that runs; it does not wait. The one exception is a kill [during a
stop](#stop-kill-and-restart).

- **Every command that changes a container's state, record or files takes it**, for the
  call or for the whole job. A job that creates a container holds the new name's lock, and
  a rename holds both names'.
- **It is taken in one place per kind of command**: a job's by the job starter, an instant
  command's by its function in `lib/containerOperations.js`. The routes, the MCP tools and
  the backup scheduler call those functions, and no route takes a lock.
- An upload into a mount holds it from its first byte: a zip until its extract ends, a
  file until it is in place.
- **The manager's own work takes it too**, through a function it is given when it is
  configured, since it cannot import the glue. A policy restart waits its turn again,
  autostart passes the container over, and the address check looks again a minute later.
  The closing of an ended run waits for the lock. For that moment a user's command is the
  one refused.
- What follows a rename, a delete or a Local DNS change outside the record (the section,
  the last backup attempt, the `.local` name) is in `lib/workloadFollowUps.js`. It is
  best-effort: a failure there is logged and does not fail the command.

## When the backend starts

In this order, before the port opens:

1. The configured host mounts are mounted, since a container's mounts may be on them.
2. The run of a container whose process ended unseen is closed.
3. A paused container is resumed: its backup was cut short.
4. Each container with `autostart` that is not running is started. A failure is logged and
   does not stop the others.
5. The `.local` names of the running containers are published.

A container keeps running while Wisp restarts.

**When containerd does not answer at the start**, the port opens without steps 2 to 4,
and they run once, when containerd first answers. Steps 3 and 4 do not run at a later
reconnect, so a container stopped by hand stays stopped when containerd restarts; step 2
does, for a process that ended while containerd was away. Nothing that was
begun since Wisp started is undone by them.
