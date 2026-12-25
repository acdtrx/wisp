# Container Management

Wisp supports running OCI containers alongside VMs using containerd as the runtime. Containers appear in the same unified list as VMs, with filtering options.

The spec is split by area:

- [CONTAINERS-CONFIG.md](CONTAINERS-CONFIG.md) — a container's record on disk: `container.json` and its entries (network, mounts, services, devices, secrets), and the changes that need a restart
- [CONTAINERS-NETWORK.md](CONTAINERS-NETWORK.md) — how a container gets its address, and how `.local` names are published and resolved
- [CONTAINERS-IMAGES.md](CONTAINERS-IMAGES.md) — how images are named, pulled, uploaded and updated
- [CONTAINERS-LIFECYCLE.md](CONTAINERS-LIFECYCLE.md) — create, start, stop, rename and delete; the restart policy, the per-container operation lock and what the backend does at its start

## Architecture

Containers follow the same patterns as VMs: a platform facade over a Linux implementation (and a macOS stub), gRPC to containerd where VMs use DBus to libvirt, a store of their own and live data on the client, and routes that mirror the VM routes. Only the Linux implementation imports `@grpc/grpc-js`. The system's shape: `docs/ARCHITECTURE.md`.

## Ephemeral rootfs

The writable rootfs layer of a Wisp container is **ephemeral**. On every start the existing rootfs snapshot is removed and prepared again from the current library image before the task is created. Anything a container needs to persist across restarts must be stored under a Local mount (`files/<mountName>` in the container directory), a Storage-sourced mount, or a tmpfs mount (which is itself ephemeral but kernel-managed).

Consequences:

- **Image updates** are picked up automatically on next start. The container always boots from whatever the library currently holds for its image reference.
- **Package installs and `/etc` edits** done inside a running container do **not** survive a stop. Tools that customize a system after first boot must run as part of the image build, an entrypoint script reading mounted config, or an app's `appConfig`/derived mounts.
- **Identity changes** (e.g. **rename**) do not need to preserve any rootfs state — the snapshot under the old key is dropped at rename time and the next start re-prepares one under the new key.

## containerd Connection

- Socket: `/run/containerd/containerd.sock` (override: `WISP_CONTAINERD_SOCK`)
- Namespace: `wisp` (set via gRPC metadata header `containerd-namespace: wisp`)
- Required version: containerd 2.0+
- The vendored proto files' **field numbers must match the installed containerd**: a definition from another major version decodes mounts wrongly and task create fails.

## Name validation

A container name is checked by one schema ([ERROR-HANDLING.md → Name validation](ERROR-HANDLING.md#name-validation)) wherever one arrives: every `/api/containers/:name/*` path, a create's or a rename's body, a container backup's and restore's names, the console WebSocket and the MCP tools' `name` argument. It requires:

- length 1–63
- letters and digits, with single `.`, `_` or `-` between them: none at the start or the end, and no two together. The name is the container's id in containerd, and this is containerd's rule for one, so a name Wisp takes is never refused at the create's last step
- no `/` or `\`; used as sent, never trimmed

A name that breaks it answers **400** `VALIDATION_FAILED` (settled 2026-11-20: a schema-shape refusal, no longer 422). The container manager checks a name it is given again (**422** `INVALID_CONTAINER_NAME`), with a copy of the rule of its own, for callers that reach it without the schema: every path it builds from a name is guarded against traversal, and the manager imports no Wisp glue.

## Lists and state

- **A list that could not be read is never an empty list** (settled 2026-11-22). The container list returns every container or throws (`NO_CONTAINERD`, an unreadable containers directory or `container.json`, a failed task lookup), and it tells its subscribers only when its answer changes, a list or an error.
- The list follows containerd's task and container events, every `container.json` write, every restart-policy schedule, cancel and fire, and the end of every image-update check. The events subscription reconnects by itself (1 s, doubling to 30 s). A stream error also marks the list stale, so the next read asks containerd and reports it down; the same reconnect picks up a containerd that was not running when Wisp started.
- Connected without event watching (the start's state migrations) there is no cache and no subscription: every list call reads disk and task state and returns real state or throws — [UPDATES.md → Runner](UPDATES.md#runner).
- **One "is it on"**: a container is on when its task is running or paused. One wait for a task to stop. One name check, for create, rename and restore as new.
- Uptime and the task's start time are read from `/proc`, so they survive a backend restart. The manager has its own reader, as vmManager has: each manager stays extractable.

## Interactive console (exec)

The container page's **Console** is a terminal on **`GET /ws/container-console/:name`** (close codes and client behaviour: [CONSOLE.md](CONSOLE.md) § Container console sessions).

- Requires the container **task** to be **running**.
- The shell is `/bin/sh` on a PTY, with `TERM=xterm-256color`, under the same **UID/GID** as the main container task (`runAsRoot` in `container.json` vs deploy user).
- **Binary** WebSocket frames carry the terminal's bytes; a **text** frame `{ type: "resize", cols, rows }` resizes the PTY. When the shell exits the backend closes the WebSocket with **`1000` `session ended`**.
- The session's named pipes live under **`${containersPath}/.exec-sessions/`**, not `os.tmpdir()`: systemd **PrivateTmp** on the Wisp service would hide them from containerd.
- The backend opens **its ends of the pipes before the exec is started**: the shim opens the other ends with blocking opens during the start, so opening afterwards deadlocks until containerd times out.
- On WebSocket close (or a failed exec setup) nothing is left running: a shell still alive is killed and waited for (bounded at 5 s) before the exec is deleted — the shim refuses to delete a live exec, which would leave it behind — and the pipes and the session directory are removed. A WebSocket that closes while the exec is still being set up gets the same teardown as soon as setup finishes.
- **Exec FIFO I/O stays off the libuv threadpool** *(settled 2026-10-16)*. The pipe ends are non-blocking fds the event loop polls, not `fs` streams: their blocking opens and reads pin a pool thread for as long as a console sits idle, and four idle consoles stalled every file, DNS, crypto and zlib call in the backend.
- **A non-interactive exec** (an app's reload command) has one timeout for the whole run — process exit and both pipes drained. On expiry the process is killed and reaped; no exec process, open fd or session directory outlives the call on any path.

## OCI Runtime Spec

What a container runs with, built from `container.json` and the image config:

- Namespaces: pid, ipc, uts, mount, network, cgroup. The network namespace is joined by **`path: /var/run/netns/<name>`**, the one CNI configured (a bare `network` namespace would be a new empty one, without the veth).
- Capabilities: the standard container set (chown, net_bind, etc.)
- **Seccomp:** every task runs under **Docker's default seccomp profile** (settled 2026-10-16), so images that run under Docker run here. The profile is vendored unmodified from moby/profiles (tag `seccomp/v0.2.4`, Apache-2.0, with its notice) and converted to the OCI form as moby does, for the host's arch, kernel and the capability set above. Unlisted syscalls fail with `EPERM`; with no `CAP_SYS_ADMIN` that includes `mount`, `unshare`, `setns` and namespace-creating `clone` flags, `clone3` returns `ENOSYS`, and `AF_ALG` / `AF_VSOCK` sockets are refused. There is no per-container opt-out (backlog: *Per-container seccomp opt-out*).
- Default mounts: proc, dev, devpts, shm, mqueue, sysfs, cgroup, run
- **Process user:** the **backend process UID/GID** (the systemd deploy user) by default, so files created on bind mounts under `files/<name>/` remain owned by that user and the backend can delete them. When **`runAsRoot: true`** is set, UID/GID are 0 — required for images that write to root-owned directories inside the container — and each **Local** bind mount is idmapped ([Idmapped Local mounts](CONTAINERS-CONFIG.md#idmapped-local-mounts)).
- User bind mounts: `rbind` (+ `ro` when `readonly`), from the source resolved right before task create ([Mount entry](CONTAINERS-CONFIG.md#mount-entry)).
- **Host devices:** [Devices entry](CONTAINERS-CONFIG.md#devices-entry).
- CPU quota/period from `cpuLimit`, memory limit from `memoryLimitMiB`, and no swap (`memory.swap.max` 0 in the container's cgroup), with a limit or without one
- `/etc/resolv.conf` is bind-mounted. On the primary bridge (not a VLAN sub-bridge — names matching `*.<n>` or `*-vlanN`) it is the shared `/var/lib/wisp/container-resolv.conf`, which names the DNS forwarder ([Local DNS](CONTAINERS-NETWORK.md#local-dns-mdns)); on a VLAN sub-bridge it is the host's upstream resolvers (`/run/systemd/resolve/resolv.conf` on resolved hosts, else `/etc/resolv.conf`). **The decision is by bridge name, not by probing the bridge's addresses**: a probe would race a moment the stub address is missing, such as the network being re-applied, and fix the wrong resolver into the container's run.

## Error Codes

Every container code, with its status and meaning: [ERROR-HANDLING.md → Codes](ERROR-HANDLING.md#codes).

## Frontend

The container page: [UI-CONTAINER.md](UI-CONTAINER.md). The list, the sidebar and how a page follows the server: [UI.md](UI.md) and `docs/FRONTEND-RULES.md`.

## Timeouts

(settled 2026-11-12, CODING-RULES §6.) 
- containerd gRPC: every unary call **30 s** unless named here; content reads **60 s**; an image pull has no total bound and is stopped after **5 min** without progress on containerd's transfer progress stream — no byte fetched or extracted (settled 2026-11-13); snapshot removal and image delete (which waits for garbage collection) **2 min** (settled 2026-11-13); `tasks.wait` none — it lasts as long as the process. Channel keepalive pings every **6 min** with a **20 s** timeout while a call is active (containerd refuses pings more often than every 5 min), so a dead containerd drops the events stream, which resubscribes.
- Zip mount uploads: the listing **30 s**; the extract, a job, has no total bound and is stopped after **5 min** with neither an output line nor bytes read — the job fails with `CONTAINER_ZIP_EXTRACT_TIMEOUT` (settled 2026-11-13). FIFO creation for an exec: **5 s**.
- Mount uploads and mount content writes: dropped after **60 s** without body bytes. The mount-usage walk: **20 s**, then it answers what it has sized, `partial: true` (settled 2026-11-13).
- Start, stop, restart, delete, mount and mount-data delete, image delete, restore as new and the zip extract run as server jobs (settled 2026-11-13); their checks (not found, busy, already running / not running, in use, validation) answer on the request.
