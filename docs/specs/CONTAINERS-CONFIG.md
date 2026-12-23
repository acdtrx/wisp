# Containers — configuration

A container's record on disk: `container.json` and its entries (network, mounts, services, devices, secrets), and the changes that need a restart. Part of [CONTAINERS.md](CONTAINERS.md), which holds what the parts share.

## Data Model

Each container has a directory at `/var/lib/wisp/containers/<name>/`:

```
/var/lib/wisp/containers/<name>/
  container.json        # Source-of-truth config
  files/                # Per-mount backing paths: files/<mountName> (file) or files/<mountName>/ (directory)
  runs/
    <runId>.log         # stdout/stderr for one task run
    <runId>.json        # sidecar metadata for that run
```

**Owner-only (settled 2026-10-16).** The container directory is `0700` and `container.json` is `0600`: it holds secret env values in plaintext. Every `container.json` write applies the mode, and a restore (as new and in place) sets the restored container directory to `0700` whatever mode the archive recorded. Nothing but the backend reads this directory; the container's process only ever sees its mount points. What is inside `files/` keeps its own modes (the container reads and writes there).

**One read, atomic writes (settled 2026-11-22).** Every reader of `container.json` (the list, start, exec, mount content, autostart, restore, boot cleanup) goes through one read: a missing file is `CONTAINER_NOT_FOUND`, one that cannot be read `INTERNAL_ERROR`, anything that is not a JSON object `PARSE_ERROR`, so a broken file is reported as broken, not as "not found". Writes are atomic (temp file, fsync, rename), with the temp-file suffix the boot cleanup looks for. Nothing outside containerManager writes the file except through the manager's exports.

**Per-run log files.** Every start that creates a new task allocates a fresh **runId** — a filesystem-safe ISO-8601 timestamp (`2026-04-18T12-34-56-789Z`, colons and dots replaced with hyphens). The task's `stdout` and `stderr` both go to `runs/<runId>.log`, which the containerd shim opens and writes.

Alongside each log file, the backend writes a JSON sidecar with run metadata:

| Field | Type | Description |
|-------|------|-------------|
| `runId` | string | Matches the filename stem. |
| `startedAt` | string | ISO 8601 time the run was allocated (immediately before the task is created). |
| `endedAt` | string \| null | ISO 8601 time the task exited. Null while the run is active. |
| `exitCode` | number \| null | Process exit status. Null while the run is active, or when the exit code is unavailable. |
| `imageDigest` | string \| null | Library image digest the container was running at the time of the run, if known. |

**Live log stream** *(settled 2026-10-16)*. The logs SSE (`GET /api/containers/:name/logs`) delivers every line of the run exactly once, in order: the history is the last 500 **complete** lines, and the tail continues from exactly where the history ended — no gap between history and tail, no line in both. A write that ends mid-line (or mid UTF-8 sequence) is held until its newline lands. A trailing line without a newline is delivered once the run has ended (sidecar `endedAt` set), or when it exceeds 64 KiB. The run-log history (MCP `get_container_logs`) returns the last N segments including a trailing partial line, and reads only the file's tail: it never loads a whole run log.

**Retention.** The newest **10** runs are kept; older log+sidecar pairs are pruned on every new-run allocation. No separate GC job. Container delete removes the whole container directory, including all runs.

**Finding the current run.** The active run is the one whose sidecar has `endedAt === null`; the "current" run is not tracked in memory, so a container mid-run looks identical across backend restarts. A stop, a kill, or a start that finds a stale task writes `endedAt` and `exitCode` together. A task that exits on its own is finalized on its `/tasks/exit` event, with the event's exit status *(settled 2026-11-12)* — unless the container already runs a newer task, so a late event never ends the newer run. That finalize takes the [operation lock](CONTAINERS-LIFECYCLE.md#per-container-operation-lock); a container another operation holds is left to it. Already-finalized sidecars are not rewritten.

### container.json Schema

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `name` | string | (required) | Container name (alphanumeric, 1-63 chars) |
| `uuid` | string | (auto) | Stable identity, a random UUID: made at create and when a backup is restored as a new container, kept by a rename and by a restore in place. Clients follow a rename by it, as they follow a VM by its libvirt UUID (settled 2026-11-16). Server-managed: not writable via PATCH. |
| `image` | string | (required) | OCI image reference (e.g. `nginx:latest`) |
| `command` | string[] \| null | null | Command override (default: image entrypoint+cmd). See [Command override](#command-override) |
| `cpuLimit` | number \| null | null | CPU limit in cores (e.g. 2.0) |
| `memoryLimitMiB` | number \| null | null | Memory limit in MiB. A container uses no swap, with or without a limit: the limit is one on RAM, and a process past it is killed for memory. Both are set when the container starts |
| `restartPolicy` | string | `"unless-stopped"` | One of: `never`, `on-failure`, `unless-stopped`, `always` (anything else is rejected with `CONFIG_ERROR`; a missing field reads as `unless-stopped`). What happens when the main process exits on its own — see [Restart policy](CONTAINERS-LIFECYCLE.md#restart-policy). Applies immediately, no restart needed. |
| `autostart` | boolean | false | Start on backend boot (host boot and every `wisp` restart) — the only boot mechanism; see [Restart policy](CONTAINERS-LIFECYCLE.md#restart-policy) for how the two relate |
| `autoBackup` | boolean | false | Include in the daily scheduled backup (see [BACKUPS.md → Scheduled backups](BACKUPS.md#scheduled-backups)). A running container is briefly paused while archived. |
| `runAsRoot` | boolean | false | Run the container process as UID/GID 0 instead of the Wisp deploy user. Required for images that write to root-owned directories (e.g. OpenWebUI). When true, **Local** bind mounts get a per-mount **idmapped mount** (size:1) that maps the configured `containerOwnerUid`/`containerOwnerGid` (defaults 0/0) to the host deploy UID/GID — so files written by that in-container UID land on disk owned by the deploy user and the backend can clean them up without `sudo`. Storage-sourced mounts never get idmappings. See [Mount entry](#mount-entry) and [Idmapped Local mounts](#idmapped-local-mounts). Requires restart. |
| `localDns` | boolean | false | Enable mDNS registration for this container on the LAN. New containers default to `true`; existing containers without this field are treated as `false` for upgrade safety. |
| `services` | array | `[]` | Optional mDNS service advertisements (SRV+TXT) tied to the container's `<name>.local` host. See [Service entry](#service-entry). Requires `localDns: true`. |
| `env` | object | `{}` | Environment variables. Structured shape: `{ KEY: { value: string, secret?: true } }`. Entries without `secret` are plaintext; `secret: true` marks the entry as write-only — see **Secret env vars** below. |
| `mounts` | array | `[]` | Bind mount definitions (see Mount entry); Local backing data lives under `files/<name>`, Storage-sourced entries resolve to `<settings.mounts[sourceId].mountPath>/<subPath>` |
| `devices` | array | `[]` | Host device passthrough (see [Devices entry](#devices-entry)). Currently only `type: "gpu"` (Intel/AMD render nodes); v1 caps the array at one entry. |
| `network` | object | `{ "type": "bridge" }` | Network configuration (see below) |
| `exposedPorts` | string[] | `[]` | Ports declared by the image (`EXPOSE` directives), e.g. `["80/tcp", "443/tcp"]`. Set at create time from the OCI image config; informational only (containers expose all listening ports on the LAN) |
| `createdAt` | string | (auto) | ISO 8601 creation timestamp |
| `iconId` | string \| omitted | omitted | Optional UI icon key (same ids as VM icons in the app; default client icon when omitted) |
| `app` | string \| omitted | omitted | App registry ID (e.g. `”caddy-reverse-proxy”`). When set, the container uses a dedicated app module for config management. See [CUSTOM-APPS.md](CUSTOM-APPS.md). |
| `appConfig` | object \| omitted | omitted | Structured config for the app. Shape is app-specific. Only present when `app` is set. Source of truth — `env`, `mounts`, and mount files are derived from it. |
| `pendingRestart` | `{ since }` \| omitted | omitted | Restart-required flag: `since` is the ISO time a change the running process can't pick up live was saved — a change to a restart-relevant field while running, or an `appConfig` change the app cannot live-reload. See [Config changes that need a restart](#config-changes-that-need-a-restart). Dropped once the task is seen to have started after `since`. Server-managed: not writable via PATCH. (Image-version drift is surfaced via the derived `updateAvailable` field on API responses; it's not persisted.) |
| `imageDigest` | string \| omitted | omitted | Server-managed: top-level manifest/index digest (`sha256:…`) of the library image the container's rootfs was last built from. Written at **create** and refreshed on every start when the library digest has changed. Used by the image update checker to detect drift. Not writable via PATCH. |
| `imagePulledAt` | string \| omitted | omitted | Server-managed: ISO 8601 timestamp of the last `imageDigest` change (i.e. when the container last adopted a new image). Not writable via PATCH. |
| `scheduledRestart` | object \| null (derived) | null | Not stored on disk — on list and detail responses. `{ attempt, at }` while the restart policy has a restart scheduled for this stopped container (`attempt` counts restarts in the current crash loop, `at` is the epoch-ms time the backoff timer fires), else `null`. See [Restart policy](CONTAINERS-LIFECYCLE.md#restart-policy). |
| `updateAvailable` | boolean (derived) | omitted | Not stored on disk — derived at read time when the list/detail endpoints build their response. `true` when the container's task is RUNNING or PAUSED **and** its stored `imageDigest` no longer matches the library's current digest for `image`. Stopped containers always read as `false`; they adopt the new digest automatically on next start. Not writable via PATCH. |

### Command override

`command` is the process argv, stored exactly as sent; `null` (or an empty array) runs the image's entrypoint + cmd. It is edited as **one line of shell-style quoting** *(settled 2026-10-16)*: the stored argv is shown with each argument quoted only when needed (`sh -c 'sleep 5 && echo hi'`), and the typed line is split back with the same rules — whitespace separates arguments, `'…'` is literal, `"…"` honours `\"` `\\` `\$` `` \` `` only, `$'…'` takes ANSI-C escapes (`\n`, `\t`, `\xHH`, …; the formatter uses it for arguments holding newlines or control characters), and `\` escapes one character outside quotes. Formatting then parsing returns every argv unchanged, so a command set through the API survives a UI edit, and a re-quoted line with the same argv is not re-sent. Only the quoting is shell-like — no shell runs, so `$VAR`, globs, `|`, `&&` are literal characters (use `sh -c '…'`). An unterminated quote or a trailing backslash fails the save with an error; blank saves `null`.

### `network` object

| Field | Type | Description |
|-------|------|-------------|
| `type` | string | `bridge` — container is attached as a veth port on a host Linux bridge (LAN DHCP). The only value: PATCH refuses any other, **400** `VALIDATION_FAILED` (its body's schema; *settled 2026-11-12*). |
| `interface` | string | Host Linux bridge used as the parent for the container's veth pair (e.g. `br0` or a VLAN sub-bridge `br0-vlan10`). Required at start; a setup-time probe rejects anything that is not an existing Linux bridge. At **create**, defaults to the host's default bridge: `WISP_DEFAULT_BRIDGE`, else the bridge holding the host's default route, else the first whose name is not VLAN-style (`br0-vlanN` / `iface.VID`), else the first listed. |
| `ip` | string \| omitted | Set by the backend after a successful CNI **ADD** (IPv4 with mask, e.g. `192.168.1.50/24`). Not writable via PATCH while the task is running (ignored in the merge). |
| `ip6` | string \| omitted | Set by the backend when the running container's netns holds a global-scope IPv6 (with prefix, e.g. `fdc0:…:ad5f/64`). Kernel SLAAC from the LAN's router advertisements — nothing in the CNI/DHCP layer requests IPv6; the address is observed from `/proc/<taskPid>/net/if_inet6` by the 60 s network probe (GUA preferred over ULA; link-local/tentative/deprecated/temporary skipped). Absent on LANs without an IPv6 prefix. Not user-writable. |
| `mac` | string | Required. Locally administered unicast format (`aa:bb:cc:dd:ee:ff`). Assigned at create (random if omitted), persisted in `container.json`, and passed to the CNI bridge plugin on each **ADD** so the DHCP client identity (and therefore the lease) stays stable across stop/start. User-editable via PATCH when the container is **not** running (`running` / `paused` / `pausing` block MAC or interface changes). |

### Mount entry

| Field | Type | Description |
|-------|------|-------------|
| `type` | string | `"file"` — bind a single host file; `"directory"` — bind a host directory; `"tmpfs"` — kernel-managed in-memory mount, no host backing (see [tmpfs mounts](#tmpfs-mounts)) |
| `name` | string | Single path segment: storage key. Must be unique among mounts. For Local entries it also names the backing directory under `files/<name>`. For Storage-sourced and tmpfs entries it is purely a config key. |
| `containerPath` | string | Absolute path inside the container (unique among mounts) |
| `readonly` | boolean | Bind mount read-only when true. Rejected on tmpfs entries (`INVALID_CONTAINER_MOUNTS`). |
| `sourceId` | string \| null | Optional; directory mounts only. When set, references an entry in **`settings.mounts`** (see [STORAGE.md](STORAGE.md)) and the bind source lives on that mount instead of `files/<name>`. `null`/absent = Local. Rejected on tmpfs entries. |
| `subPath` | string | Sub-path inside the referenced storage mount (relative; no `..`; empty = mount root). Only meaningful when `sourceId` is set. Rejected on tmpfs entries. |
| `containerOwnerUid` | integer (0–65535) | In-container UID to map to the host deploy UID via a **size:1 idmapped mount**. Default `0` (root). Only consumed when `runAsRoot` is true and the mount is **Local** — ignored on Storage-sourced mounts and rejected on tmpfs. See [Idmapped Local mounts](#idmapped-local-mounts). |
| `containerOwnerGid` | integer (0–65535) | In-container GID to map to the host deploy GID via a size:1 idmapped mount. Default `0` (root). Same activation conditions as `containerOwnerUid`. |
| `sizeMiB` | integer (1–2048) | tmpfs only. Cap on the tmpfs mount in MiB. Default `64`. Ignored / rejected on file and directory mounts. |
| `secret` | `true` \| omitted | File mounts only (`secret: true` on a directory/tmpfs entry, or a non-boolean, → `INVALID_CONTAINER_MOUNTS`). The file's content is **write-only** — see [Secret file mounts](#secret-file-mounts). Persisted only when `true`. |

**Host-path resolution:**
- Local: `<containersPath>/<name>/files/<mount.name>`
- Storage: `<settings.mounts[sourceId].mountPath>/<mount.subPath>`
- tmpfs: no host path (kernel-allocated)

**Replacing the list (`PATCH` `mounts`).** The manager never deletes mount data on its own (settled 2026-10-16), so no caller can lose data by rearranging a list: a Local mount that leaves the list — or stays under its name but now points at a Storage source *(settled 2026-11-12)* — keeps `files/<name>` and is reported back, and the caller deletes it explicitly (the delete refuses a name still configured as a Local mount). The generic `PATCH /api/containers/:name` route does exactly that, so for API callers dropping a Local mount from `mounts` still deletes its data — the same contract as `DELETE /mounts/:name`. App flows decide per mount ([CUSTOM-APPS.md](CUSTOM-APPS.md), Live Reload). An optional **`mountRenames`** object (`{ "<oldName>": "<newName>" }`, only alongside `mounts`) marks entries of the new list as renamed current mounts: a Local mount's `files/<old>` moves to `files/<new>` with its contents, like a row-scoped rename. Rules: `oldName` is a current mount; `newName` is in the new list, has the same type, and is not a current mount (swaps and chains take two saves); `files/<new>` must not already exist on disk (**422** `CONTAINER_MOUNT_DUPLICATE`). Violations → **422** `CONFIG_ERROR`. If a move or the config write fails, completed moves are reversed.

After **PATCH** persists **`mounts`**, or after **POST** `/api/containers/:name/mounts` adds one mount, the backend creates any **missing** backing artifact automatically (Local: empty file/directory under `files/<name>`; Storage: the sub-path inside the mounted storage root) so new rows are usable without a separate **Init** call.

**Pre-start checks** for Storage-sourced entries validate that:
- The referenced `settings.mounts[sourceId]` still exists (otherwise `CONTAINER_MOUNT_SOURCE_MISSING`).
- The storage mount is currently mounted (otherwise **503** `CONTAINER_MOUNT_SOURCE_NOT_MOUNTED` — user mounts it in Host Mgmt → Storage and retries).
- `realpath(<mountPath>/<subPath>)` stays within `realpath(<mountPath>)` — symlink escapes are rejected with `CONTAINER_MOUNT_SOURCE_UNSAFE`. A missing sub-path is created one component at a time from the resolved root, each existing component checked first (a symlink is followed only when its target stays inside the root), so nothing is ever created outside the storage root.

**Re-check at task create (settled 2026-10-16).** The checks above run early in a start, before the network wait (fail fast). Immediately before the task is created every bind source — Local and Storage — is resolved again with `realpath` and re-checked against its root (and Storage's mounted state), and the OCI spec binds **that resolved path**, never the configured one. A symlink swapped into a sub-path during the DHCP wait therefore fails the start with `CONTAINER_MOUNT_SOURCE_UNSAFE` instead of being bound.

**Delete semantics:** removing a mount row or deleting the container itself leaves Storage-sourced sub-paths untouched (user data outside the container directory). Local backing files/directories are removed (row delete, generic `PATCH` dropping the row, container delete with files). **Rename** (row `PATCH` with a new `name`, or `mountRenames`) moves the Local backing store and refuses when `files/<newName>` already exists.

**Zip upload** (`POST /api/containers/:name/mounts/:mountName/zip`) is available for Local directory mounts only — Storage-sourced rows reject the call with `CONTAINER_MOUNT_TYPE_MISMATCH`. The archive's paths are listed and checked before anything is extracted.

### tmpfs mounts

`type: "tmpfs"` mounts are kernel-managed in-memory filesystems. They have no host backing — contents live only in RAM (subject to the `sizeMiB` cap) for the lifetime of the container task and are wiped on stop/restart. Use them for paths that don't need to survive a restart and shouldn't write through to disk: per-session caches, runtime state directories like Samba's `/var/lib/samba`, lock/socket scratch space.

A tmpfs is mounted `nosuid,nodev,mode=1777` with its size cap, so any in-container UID can write, as in `/tmp`.

**Field rules:** `sizeMiB` is required and capped at 2048 (default 64). `sourceId`, `subPath`, `readonly`, `containerOwnerUid`, `containerOwnerGid` are rejected — providing any of them raises `INVALID_CONTAINER_MOUNTS`.

**No content endpoints:** the file-upload, zip-upload, init, and delete-data routes return `CONTAINER_MOUNT_TYPE_MISMATCH` for tmpfs mounts (there is no host artifact to read or write).

**Lifecycle:** changing any field on a tmpfs mount (size, name, container path) requires a task restart, same as file/directory mounts. Removing a tmpfs row from `mounts` or deleting the container is purely a config delete — no on-disk cleanup.

### Service entry

Each `services[]` element advertises one mDNS service for the container's `<name>.local` host record:

| Field | Type | Description |
|-------|------|-------------|
| `port` | integer (1–65535) | Service port. Unique per container — one service per port. |
| `type` | string | mDNS service type matching `^_[a-z0-9-]+\._(tcp\|udp)$` (e.g. `_smb._tcp`, `_https._tcp`). |
| `txt` | object | Flat key/value map serialized as TXT records (`key=value` pairs). Empty object when none. Values coerced to strings. |

**Validation:** `port` must be an integer in [1, 65535]; `type` must match the regex above; `txt` keys must be non-empty and must not contain `=`. Adding a service for a port that already has one returns **409** `CONTAINER_SERVICE_DUPLICATE`. All service mutations are gated on `localDns: true` (otherwise **409** `CONTAINER_LOCAL_DNS_DISABLED`).

**Mutation surface:** services are managed exclusively via the row-scoped endpoints (`POST` / `PATCH` / `DELETE` `/api/containers/:name/services[/:port]`); sending `services` to **PATCH** `/api/containers/:name` returns **422** `CONFIG_ERROR`.

**Lifecycle:** services persist in `container.json` independent of run state. Live publication tracks the address registration:
- **Container start:** once the task has started (and the IP is known), every entry in `services[]` is published against the container's `<name>.local` host — read from the latest `container.json`, so a `localDns` switched off during the start publishes nothing. A start that fails after network setup publishes nothing and deregisters any services left under the name. A registration failure after the task started is logged; the start still succeeds.
- **Container stop / kill / delete:** every published service for the container is deregistered before the address itself is freed.
- **Task exits on its own** (crash, `kill -9`, the process ending): on its `/tasks/exit` event every published service is deregistered, unless the container already runs a newer task — without waiting on avahi, so the restart policy is never held up by it; a restart by the restart policy registers them again with its start. A deregister frees only the records it found, never one a concurrent register put under the same key. A task that dies while its own start is still registering its services (a crash loop) is caught by that start: it re-checks the task afterwards and drops the services if the task is gone.
- **`localDns` toggled off:** all services are deregistered alongside the address.
- **`localDns` toggled on (running):** the address is republished and every entry in `services[]` is registered.
- **Per-row mutation while running:** applied live (no task restart). An update is a deregister and a register.

Service publication is best-effort: if Avahi is unavailable, services are kept in memory and registered the next time avahi-daemon appears, as address registrations are ([Publishing](CONTAINERS-NETWORK.md#publishing-avahi-daemon-via-dbus)).

### Idmapped Local mounts

When `runAsRoot` is true on a container, every **Local** directory/file bind mount carries a per-mount idmap that translates a single in-container UID/GID pair to the host deploy UID/GID. This makes files created inside the container land on the host with ownership the backend can read/delete without `sudo`. Storage-sourced mounts never get an idmap (CIFS/SMB/NFS support is inconsistent and the data lives outside the container directory anyway).

**Mapping shape**: for each Local mount under `runAsRoot`, the mapping is attached **unconditionally** — there is no no-op short-circuit, even when `containerOwnerUid === deployUid`, so the contract is the same for every mount: exactly one in-container UID/GID writes through it cleanly.

```js
uidMappings: [{ containerID: deployUid, hostID: containerOwnerUid, size: 1 }]
gidMappings: [{ containerID: deployGid, hostID: containerOwnerGid, size: 1 }]
```

> ⚠ **Field-name gotcha:** the OCI runtime spec for `mounts[].uidMappings` uses the *opposite* convention from `linux.uidMappings` (full user namespaces). For mount idmaps, **`containerID` = UID on the source file system (on-disk)** and **`hostID` = UID at the destination mount point (what the container sees)**. Getting this backwards makes bind-source files read as `nobody:nogroup` and the container's writes fail with `EOVERFLOW`.

**Implications of size:1 (one container UID translates, others don't):**
- *Reads* of files owned by other (unmapped) UIDs through the idmapped mount appear as `overflowuid`/`overflowgid` (typically `65534`, `nobody:nogroup`).
- *Writes* by other in-container UIDs **fail at the syscall** with `EOVERFLOW` (`"Value too large for defined data type"`); the file is not created on disk at all. This *is* the contract — exactly the configured in-container UID/GID may write through this mount.
- Each Local mount is assumed to be written by one container UID. If the container needs to write as both root and a worker UID to the same path, split into two mounts (each with its own owner UID).

**Runtime requirements**: idmapped mounts require **runc ≥ 1.2.0** and a recent kernel (≥ 5.19 in practice); every containerd setup accepts brings such a runc. With an older runc, container task creation fails with an OCI spec error.

**Idmap is an on-disk ownership shift, not a security boundary.** The container process still runs as real host UID 0 with all capabilities (no user namespace is added). Only the inode ownership stored on the bind source is translated.

### Devices entry

Host device passthrough for containers. Unlike VM PCI passthrough (VFIO), the host kernel driver still owns the device — the container only gets the existing character-device node, so host and container share the device through the host's driver.

| Field | Type | Description |
|-------|------|-------------|
| `type` | string | `"gpu"` — Intel/AMD render node (`/dev/dri/renderD<N>`). NVIDIA is **not supported** in v1 (would require nvidia-container-toolkit + CDI). |
| `device` | string | Absolute host path. For `type: "gpu"`, must match `/dev/dri/renderD\d+` (DRM render node, no master/auth required). `/dev/dri/card<N>` is **not** accepted. |

**Validation rules:**
- `devices` must be an array.
- v1: at most **one** entry.
- Each entry's `type` must be `"gpu"` (other types are rejected with `INVALID_CONTAINER_DEVICES`).
- For `type: "gpu"`, `device` must match `^/dev/dri/renderD\d+$`. No symlink resolution — the literal path is what the container gets.
- Unknown keys are rejected.

**In the container:** the device node (`0660`, group: the host's `render` group), a device-cgroup rule allowing it (without the rule, cgroup v2 denies the open even though the node is visible), and membership of the host's `render` group (or `video`) for the process. The group's GID is looked up at every start, never cached: distros differ.

**Pre-start check:**
- A `gpu` entry's `device` must still match `^/dev/dri/renderD\d+$` — re-checked here, not only at PATCH/create, because `container.json` can also arrive from a backup archive. Otherwise start fails with `INVALID_CONTAINER_DEVICES` (422).
- The configured `device` path must exist and be a character device. If missing (driver glitch, hardware change, hot-removal), start hard-fails with `CONTAINER_DEVICE_MISSING` (503). The container is not auto-cleared of its `gpu` entry: the failed start makes a lost GPU visible to a user who set up hardware acceleration.

**Concurrency:** DRM render nodes are designed for concurrent open by multiple processes. Multiple Wisp containers (and the host itself) can hold the same device simultaneously. No exclusivity bookkeeping in Wisp.

**Restart required:** any change to `devices` requires a task restart — see [Config changes that need a restart](#config-changes-that-need-a-restart).

**Detection (host side):** `GET /api/host/gpus` lists the host's Intel and AMD render nodes ([API-HOST.md](API-HOST.md)); NVIDIA is filtered out for v1. When multiple GPUs are present, the user picks one — Wisp does not auto-select beyond what the picker offers.

### Secret env vars

Individual env vars can be marked `secret: true` to hide their values from the UI. Secret values are persisted in `container.json` like any other env var (the OCI process needs them at runtime), but:

- **`GET /api/containers/:name`** strips the value and returns `{ value: null, secret: true, isSet: boolean }` for every secret entry. `isSet` is `true` when a value is stored on disk.
- **`PATCH /api/containers/:name`** only accepts env-var changes through the **`envPatch`** delta (a plain `env` field is rejected with `CONFIG_ERROR`). See [API-CONTAINERS.md](API-CONTAINERS.md) for the delta shape.
- Flipping a key from `secret: true` to `secret: false` without providing a new value clears the stored value server-side: the UI never received the old value, so there is nothing to preserve. The UI warns the user before flipping the toggle.
- Creating a brand-new secret key without a `value` is rejected with `CONFIG_ERROR` (`Secret env var "X" requires a value`).

A container backup restores the env shape it holds: backups are outside the state migrations' reach, and container backups exist only since 2026-05-02, after both shape changes (settled 2026-11-12).

### Secret file mounts

A file mount can be marked secret — the same model as secret env vars (settled 2026-10-16). The file is stored in plaintext under `files/<name>` (the container reads it), owner-only on the host (below), but:

- **Content is write-only for every caller** — session or token, read or admin scope. `GET /api/containers/:name/mounts/:mountName/content` answers **403** `CONTAINER_MOUNT_SECRET`; `PUT …/content` and `POST …/file` work as for any file mount. The manager's own content read refuses a stored `secret: true`, so no internal caller can read one back either.
- **Metadata only on output.** `GET /api/containers/:name` (and MCP `get_container`) returns secret file mounts with `secret: true`, `isSet` (the file is non-empty) and `sizeBytes` (`null` when no file is on disk). The mount-usage endpoint still reports its size.
- **Un-marking empties the file.** Turning `secret` off — row `PATCH` `{ secret: false }`, or a whole-list `PATCH` whose entry for that mount (by name, or as a `mountRenames` target) lacks the flag or changes type — truncates the file **before** the config is written, so dropping the flag can never make the content readable. Marking a mount secret keeps its content.
- **Host mode `0600`** (settled 2026-10-16). Every secret file mount's backing file — stored `secret: true` or app-declared — is mode `0600`; the container still reads it, as the deploy user that owns the file or, with `runAsRoot`, as root through the mount's idmap. A write sets the mode **before** the content, so the content never sits under a wider mode; marking a mount secret sets it right after the config write. **Un-marking** empties the file first, then gives it the mode of any new mount file. Plain mounts are untouched: an existing file keeps its mode across writes.
- **No restart for the flag.** `secret` is not part of the OCI spec, so a row `PATCH` that changes only `secret` sets no `pendingRestart`, even while running.
- **App containers** derive secrecy from their app module, read at request time from the stored appConfig — no stored flag; see [CUSTOM-APPS.md § Mount content routes](CUSTOM-APPS.md#mount-content-routes). The effective rule is "stored `secret: true` **or** declared by the app".
- **Backups** carry secret mount files like any other mount data (and like secret env values), owner-only — see [BACKUPS.md § Backup file modes](BACKUPS.md#backup-file-modes).

## Config changes that need a restart

`PATCH /api/containers/:name` always writes `container.json`; it never restarts the container. For a **running** container, changes to these fields do not reach the process until the next start — the process environment, mounts, devices, and resource limits are fixed when the task is created:

`image` · `command` · `cpuLimit` · `memoryLimitMiB` · `env` · `mounts` · `devices` · `network` · `runAsRoot`

The mount CRUD endpoints set the same flag. MAC/interface changes are the exception — rejected outright while running with `CONTAINER_MUST_BE_STOPPED` rather than deferred.

**One rule decides "changes"** (settled 2026-11-22): those fields are compared before and after the write — `mounts` and `devices` normalized, a mount's `secret` and the network's `ip`/`ip6` left out, `env` whatever its key order — and the flag is set iff the container is on (its task running or paused) and they differ. The config save, the mount rows and the start's settle all use the rule, so re-sending a current value flags nothing, whichever field it is. An app's save adds its own reasons, which are about reloading the running app, not about the config: it has no reload command and a mount file's content changed, the reload failed, or the app's hook says so. A container that needs a restart is not reloaded at all: when the save changes the env, the mount layout or the devices, or the container is already flagged, the reload is skipped, because the running task lacks what the new files were written for, and a reload against it would fail a save that only needed a restart ([CUSTOM-APPS.md](CUSTOM-APPS.md), Live Reload; the MCP `update_app_config` tool runs the same path).

- `pendingRestart: { since: <now> }` is persisted in `container.json`; the restart badge follows it on the container record (the PATCH answers 204).
- The page shows "Restart to apply" in its header ([UI-CONTAINER.md](UI-CONTAINER.md)).

**The flag follows the same rule as a VM's** (settled 2026-10-16; [VM-MANAGEMENT.md → Restart-required flag](VM-MANAGEMENT.md#restart-required-flag)): a container needs a restart iff `pendingRestart` exists **and** its task's init process has not started since `since` (its start time read from `/proc`). A config read leaves out a flag the running task started after. Reads never write (`CODING-RULES.md` §16). **The start clears the flag** *(settled 2026-11-12)*: once the task has started, the start re-reads `container.json` and either sets a fresh flag — a restart-relevant field was saved after the spec was built — or drops a flag the new task started after (a flag set while the task was starting is newer than its start and stays). Every task start goes through there (UI, API, MCP, restart policy, autostart), so no sweep is needed. If Wisp dies between the task's start and that write, the stale flag stays: reported as not in force while the task runs, shown again once it stops, dropped by the next start. A stopped container, or one whose start time `/proc` can't tell, keeps its flag.

**Setting the flag from outside the config paths** (settled 2026-10-16). The manager exports a setter, `setContainerPendingRestart(name, value)`: `true` records `since = now` (a later change moves it forward), `false` or `null` removes it, a `{ since }` flag is written as given (restoring an earlier flag exactly, as the app-config rollback does); it answers `{ changed }`. It is for code that changes a container's state some other way and knows the running task needs a restart to pick it up: `containerApps` (app config that can't live-reload) and state migrations. `PATCH` ignores a `pendingRestart` key. VMs have the same setter.
