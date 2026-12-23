# API — Host, settings and discovery

Host inventory and statistics, OS and Wisp updates, power, network bridges, host storage, application settings, LAN discovery. Shared contracts (access levels, errors, command responses, jobs, the events stream): [API.md](API.md).

## Host

### GET /api/host · `read`

Host system information.

- **200:**

```json
{
  "hostname": "string",
  "nodeVersion": "string",
  "libvirtVersion": "string | null",
  "qemuVersion": "string | null",
  "wispVersion": "string",
  "uptimeSeconds": 12345,
  "primaryAddress": "string | null",
  "kernel": "string",
  "canRunVms": true,
  "osRelease": {
    "prettyName": "string | null",
    "id": "string | null",
    "versionId": "string | null"
  }
}
```

`osRelease` is `null` on macOS (development) when the system profiler fails (there is no `/etc/os-release`). `libvirtVersion` and `qemuVersion` are typically `null` when libvirt is not connected. `canRunVms` is `false` on a host without `/dev/kvm`; always `true` on macOS (development).

### GET /api/host/stats · `read`

One sample of the host's live figures, for a client that wants them once and holds no
stream open. CPU use, power and the rates are measured for the request, over about
250 ms, so it answers after that time.

- **200:** the [`stats` topic's payload](API.md#stats-topic-payload), as the events
  stream sends it.
- **500:** the error body of the read that failed, where the stream would send an error
  frame.

### GET /api/overview · `read`

The whole deployment in one answer: what runs here, and at which address. It is what the
MCP tool `get_deployment_overview` returns ([MCP.md](MCP.md)) and what `wisp overview`
prints ([CLI.md](CLI.md)); the Home page's tiles are derived from the same gather.

- **200:**

```json
{
  "wispVersion": "3.0.0",
  "serverName": "string",
  "host": {
    "hostname": "string",
    "kernel": "string",
    "primaryAddress": "string | null",
    "uptimeSeconds": 12345,
    "libvirtVersion": "string | null",
    "qemuVersion": "string | null"
  },
  "bridges": ["br0"],
  "sections": [{ "id": "string", "name": "string" }],
  "certificate": { "domain": "example.com", "validUntil": "ISO time" },
  "containers": [
    {
      "name": "web",
      "state": "running",
      "image": "docker.io/library/nginx:1.27",
      "updateAvailable": false,
      "ip": "192.168.1.20",
      "bridge": "br0",
      "mdnsName": "web.local",
      "app": null,
      "autostart": true,
      "autoBackup": false,
      "restartPolicy": "unless-stopped"
    }
  ],
  "vms": [
    {
      "name": "ubuntu-server",
      "state": "running",
      "vcpus": 4,
      "memoryMiB": 4096,
      "profile": "linux",
      "ip": "192.168.1.10",
      "guestHostname": "myvm"
    }
  ],
  "runners": [
    {
      "name": "bench-build",
      "image": "localhost/bench-build:12",
      "runsOn": [
        {
          "name": "brave-otter",
          "label": "string | null",
          "state": "running",
          "startedAt": "ISO time",
          "ip": "192.168.1.87",
          "mdnsHostname": "bench-build-brave-otter.local"
        }
      ]
    }
  ]
}
```

- `certificate` is the certificate Wisp holds, or `null` ([CERTIFICATES.md](CERTIFICATES.md)):
  every Caddy site is under its `domain`.
- **A container's `ip`** is its address while it runs, else `null`. A container that is
  not running carries `lastKnownIp` too: its last DHCP lease, which another machine may
  hold by now.
- `mdnsName` is `null` with Local DNS off; `app` is the app's id, `null` for a generic
  container.
- **A VM's `ip` and `guestHostname`** come from the guest agent, and are `null` without
  it or while the VM is off. A VM's `autostart` is on `GET /api/vms/:name` only.
- **A runner's `runsOn`** is its runs that are on ([RUNNERS.md](RUNNERS.md)), newest
  first; a run's `ip` is `null` until it is `running`.
- No secret is in it.

### GET /api/host/bridges · `read`

List network bridge interfaces available on the host. The default bridge comes first (`WISP_DEFAULT_BRIDGE`, or the one holding the host's default route), `virbr*` last.

- **200:** `["br0", "virbr0"]`

### GET /api/host/network-bridges · `read`

List Wisp-managed VLAN bridge definitions and eligible parent bridges.

- **200:**

```json
{
  "managed": [
    {
      "name": "br0-vlan10",
      "baseBridge": "br0",
      "vlanId": 10,
      "vlanInterface": "br0.10",
      "file": "/etc/netplan/91-wisp-vlan__br0__10__br0-vlan10.yaml",
      "present": true
    }
  ],
  "eligibleParents": ["br0"]
}
```

`eligibleParents` contains only non-VLAN parent bridges with at least one non-VLAN member interface. VLAN-tagged bridges (for example `br0.10`, `br0-vlan10`) are excluded to prevent VLAN-on-VLAN chaining.

### POST /api/host/network-bridges · `admin`

Create a managed VLAN bridge.

- **Body:** `{ "baseBridge": "br0", "vlanId": 10 }`
- **202:** `{ jobId, kind, title, subject }` — a [job](API.md#job-routes) on `GET /api/jobs/:jobId/progress`; `done` result: `{ "name": "br0-vlan10", "baseBridge": "br0", "vlanId": 10, "vlanInterface": "br0.10", "present": true }`
- **400:** `VALIDATION_FAILED` — a missing `baseBridge` or `vlanId`, a `vlanId` that is not a JSON number (`"10"` is refused), or another key
- **409:** `NETWORK_BRIDGE_EXISTS` — bridge already exists
- **422:** `INVALID_NETWORK_BRIDGE_NAME`, `INVALID_NETWORK_BRIDGE_PARENT`, `INVALID_VLAN_ID`
- **503:** `NETWORK_BRIDGE_UNAVAILABLE` — not supported on this platform
- **Job errors:** `NETWORK_BRIDGE_UNAVAILABLE` — helper missing; `NETWORK_BRIDGE_APPLY_FAILED` — privilege failure, or `netplan apply` failed

### DELETE /api/host/network-bridges/:name · `admin`

Delete a managed VLAN bridge by name (removes Wisp netplan file, tears down live bridge/vlan interfaces, and reapplies netplan).

- **202:** `{ jobId, kind, title, subject }` — a [job](API.md#job-routes) on `GET /api/jobs/:jobId/progress`; `done` result: `{ name }`
- **404:** `NETWORK_BRIDGE_NOT_FOUND` — managed bridge not found
- **409:** `NETWORK_BRIDGE_IN_USE` — bridge is referenced by VM/container config
- **Job errors:** `NETWORK_BRIDGE_UNAVAILABLE` — helper missing; `NETWORK_BRIDGE_APPLY_FAILED` — privilege failure, or `netplan apply` failed

### GET /api/host/firmware · `read`

List available UEFI firmware paths.

- **200:** `["/usr/share/OVMF/OVMF_CODE_4M.fd", ...]`

### GET /api/host/gpus · `read`

List GPUs available for container passthrough (Intel/AMD render nodes). One-shot snapshot — the list rarely changes, no SSE.

- **200:**

```json
{
  "gpus": [
    {
      "device": "/dev/dri/renderD128",
      "vendor": "0x8086",
      "vendorName": "Intel",
      "pciSlot": "0000:00:02.0",
      "model": "Alder Lake-P GT2 [Iris Xe Graphics]"
    }
  ]
}
```

NVIDIA GPUs (vendor `0x10de`) are filtered out of the response — exposing them via container passthrough requires CDI / nvidia-container-toolkit, which is not implemented in v1. Hosts with no `/dev/dri/renderD*` (no GPU, or only NVIDIA) return `{ "gpus": [] }`. The UI uses the empty result to disable the GPU picker with an explanation.

### GET /api/host/usb · `read`

List all USB devices on the host (snapshot; same data as the initial SSE message on `/api/host/usb/stream`).

- **200:**

```json
[
  {
    "bus": "001",
    "device": "003",
    "vendorId": "046d",
    "productId": "c077",
    "name": "Logitech USB Mouse"
  }
]
```

### GET /api/host/usb/stream · `read`

Server-Sent Events stream of the host USB device list.

- Sends an immediate `data:` line with a JSON array of devices (same shape as `GET /api/host/usb`).
- Sends another `data:` line whenever the set of devices changes (hotplug), after debouncing.
- **200:** `text/event-stream` (persistent connection)

### GET /api/host/disks · `read`

List host block devices (removable + fixed) with mount state. A snapshot; same data as the initial SSE message on `/api/host/disks/stream` ([STORAGE.md](STORAGE.md), Detected drives).

- **200:**

```json
[
  {
    "uuid": "1c2a8d3e-9f7b-4eaa-9a2e-29ee32f1c1d0",
    "devPath": "/dev/sdb1",
    "fsType": "ext4",
    "label": "BACKUP",
    "sizeBytes": 1000204886016,
    "removable": false,
    "vendor": "ATA",
    "model": "Samsung SSD 870",
    "mountedAt": "/mnt/wisp/backup"
  }
]
```

### GET /api/host/disks/stream · `read`

Server-Sent Events stream of the host block-device list.

- Sends an immediate `data:` line with a JSON array of devices (same shape as `GET /api/host/disks`).
- Sends another `data:` line whenever a device changes (insertion / removal / partition rescan).
- **200:** `text/event-stream` (persistent connection)

### POST /api/host/updates/check · `admin`

Check for OS package updates ([HOST-MONITORING.md](HOST-MONITORING.md#os-updates)). The one route that starts the check (settled 2026-11-20). One **shared** run ([API.md → Background jobs](API.md#background-jobs)): a start while a check runs, from this route, MCP or the hourly check, answers the running job's `{ jobId, kind, title, subject }` (the same `jobId`).

- **202:** `{ jobId, kind, title, subject }` — a [job](API.md#job-routes) on `GET /api/jobs/:jobId/progress`; `done` result: `{ count: number }`; the package list is then read from `GET /api/host/updates/packages`
- **409:** `UPDATE_BUSY` — an OS upgrade is running
- **Job errors:** `UPDATE_BUSY` — the package manager is locked; `UPDATE_CHECK_UNAVAILABLE` — update script not configured, or a step stopped (see [HOST-MONITORING.md](HOST-MONITORING.md))

### GET /api/host/updates/packages · `read`

What the last [check](#post-apihostupdatescheck--admin) (or upgrade) found: the structured list of upgradable packages. It only reads: it starts no job (settled 2026-11-20 — a read token can no longer start one).

- **200:** `{ packages: [{ name: string, from: string|null, to: string }], checkedAt: string | null }` — `checkedAt` is the ISO 8601 time of the check the list comes from; before any check `{ packages: [], checkedAt: null }`

### POST /api/host/updates/upgrade · `admin`

Install OS package updates. Each line apt prints is a progress event (`{ step: "upgrading", detail }`).

- **202:** `{ jobId, kind, title, subject }` — a [job](API.md#job-routes) on `GET /api/jobs/:jobId/progress`; `done` result: `{ ok: true }`
- **409:** `UPDATE_BUSY` — a check or upgrade is already running
- **Job errors:** `UPDATE_BUSY` — the package manager is locked; `UPDATE_CHECK_UNAVAILABLE` — update script not configured, the upgrade failed, or it printed nothing for its inactivity bound

### GET /api/updates/status · `read`

Cached state of the Wisp self-update checker (hourly poll of GitHub Releases). See [UPDATES.md](UPDATES.md). The configured channel is not echoed here — the client reads `updateChannel` from `GET /api/settings`.

- **200:** `{ current, latest, available, notes, publishedAt, lastChecked, lastError, repo }`

### POST /api/updates/check · `admin`

Force an immediate self-update check. Which release is considered follows `updateChannel` from `wisp-config.json`, read at check time — see [UPDATES.md → Update channels](UPDATES.md#update-channels).

- **204:** checked; the new status (the `GET /api/updates/status` shape) follows on `{ kind: "wisp-update" }`, which every check announces — this one, a failed one and the hourly poll
- **503:** `UPDATE_CHECK_UNAVAILABLE` — GitHub unreachable, rate-limited, or response malformed; the failure is recorded in the status (`lastError`) and announced too

### POST /api/updates/install · `admin`

A [job](API.md#job-routes): downloads + verifies + extracts the new release tarball (progress `{ step, percent? }`), reports `{ step: "restarting" }`, hands over to the updater and ends with `done`, result `{ targetVersion }`. The job's stream may end before `done`, because the updater stops the backend; the UI detects completion by polling `GET /api/host` for `wispVersion === targetVersion` ([UPDATES.md](UPDATES.md)). `?force=1` (or `force=true`; any other value is **400** `VALIDATION_FAILED`) overrides the active-jobs guard.

- **202:** `{ jobId, kind, title, subject }` — a job on `GET /api/jobs/:jobId/progress`
- **409:** `UPDATE_NOT_AVAILABLE` — no update available; `UPDATE_JOBS_ACTIVE` — other jobs that must finish are running (the update checks, which may be cut, do not count) and `force=1` was not supplied; or `UPDATE_INSTALL_IN_PROGRESS` — an install is already in flight (not bypassed by `force`)
- **Job errors:** download / verify / extract / unit-trigger failure

### GET /api/host/hardware · `read`

Static/semi-static hardware details for the Host Overview tab. What each part holds and leaves out: [HOST-MONITORING.md](HOST-MONITORING.md), Host Hardware Endpoint. On macOS (dev) PCI addresses are synthetic, for sorting.

- **200:**

```json
{
  "cpu": {
    "model": "string",
    "cores": 8,
    "threads": 16,
    "mhz": 2400,
    "cacheKb": 25600,
    "coreTypes": { "performance": [0, 1, 2, 3], "efficiency": [4, 5, 6, 7] } | null
  },
  "disks": [
    {
      "name": "sda",
      "model": "string",
      "sizeBytes": 512000000000,
      "rotational": true,
      "pciAddress": "0000:01:00.0",
      "smart": {
        "supported": true,
        "overall": "healthy",
        "temperatureC": 34,
        "powerOnHours": 2387,
        "criticalWarning": null,
        "percentageUsed": 2,
        "availableSpare": 100,
        "availableSpareThreshold": 10,
        "reallocatedSectors": null,
        "pendingSectors": null,
        "offlineUncorrectableSectors": null,
        "ssdLifePercentRemaining": null,
        "lastUpdated": "2026-03-25T12:34:56.000Z",
        "error": null
      }
    }
  ],
  "filesystems": [{ "mount": "/", "device": "/dev/sda1", "totalBytes": 0, "usedBytes": 0, "availBytes": 0 }],
  "network": [{ "name": "eth0", "mac": "aa:bb:cc:...", "speedMbps": 1000, "state": "up" }],
  "memory": [{ "type": "DDR4", "sizeBytes": 17179869184, "speedMts": 3200, "slot": "DIMM_A1", "formFactor": "DIMM", "manufacturer": "Samsung", "voltage": "1.2 V" }],
  "pciDevices": [
    {
      "address": "0000:00:02.0",
      "classId": "0300",
      "classCode": "030000",
      "className": "VGA compatible controller",
      "vendor": "Intel Corporation",
      "vendorId": "8086",
      "device": "UHD Graphics 630",
      "deviceId": "3e92",
      "driver": "i915"
    }
  ],
  "system": {
    "boardVendor": "string | null",
    "boardName": "string | null",
    "boardVersion": "string | null",
    "systemVendor": "string | null",
    "systemProduct": "string | null",
    "systemVersion": "string | null",
    "biosVendor": "string | null",
    "biosVersion": "string | null",
    "biosDate": "string | null"
  }
}
```

`memory` is `null`, with `memoryError` holding the reason, when the RAM modules could not be read (the helper missing, refused or failing); `[]` means DMI lists none, and `memoryError` is then `null`. `cpu` is null only when the host reports no logical CPUs (unusual). On macOS Tier A, `cpu.coreTypes`, `mhz`, and `cacheKb` are always `null`. `cpu.coreTypes` is `null` on Linux when hybrid core groups are unavailable; when present, `performance` and `efficiency` list logical CPU IDs. Each `memory` element may include `formFactor`, `manufacturer`, and `voltage` (string, human-readable; `voltage` prefers Configured Voltage, else min–max from SMBIOS); fields are JSON `null` when absent.

Each `disks[]` entry includes `rotational` (`true` = HDD, `false` = SSD-style, `null` if unknown), and `pciAddress` (PCI BDF or `null`) so the UI can associate drives with PCI controllers. Linux disks also include `smart` summary fields: `supported`, `overall` (`healthy` / `warning` / `failing` / `unknown`, or `sleeping` — the disk is spun down and was not woken, so every other field is `null` and `error` is `null`), `temperatureC`, `powerOnHours` (cumulative power-on time, not I/O hours), `criticalWarning`, `lastUpdated`, and `error` (non-null when SMART is unavailable or read fails for that disk). When present: NVMe `percentageUsed` (0–255 per NVM Express; may exceed 100), `availableSpare`, `availableSpareThreshold`; ATA `reallocatedSectors`, `pendingSectors`, `offlineUncorrectableSectors`; `ssdLifePercentRemaining` (0–100, vendor-dependent).

A `network[]` entry's `speedMbps` is `null` when the kernel does not know the link's speed (a virtual interface, a link that is down).

`pciDevices` lists PCI functions; names come from the system PCI ID database (`pci.ids`). `classId` is the first four hex digits of `classCode` (24-bit class code). `system` is `null` when DMI is unavailable (some containers/VMs); otherwise fields are present and may be JSON `null` when not filled by firmware.

### POST /api/host/power/shutdown · `admin`

Shut down the host. Requires the `wisp-power` helper.

- **204:** the shutdown was started
- **503:** `POWER_UNAVAILABLE` — power script not configured or privilege error

### POST /api/host/power/restart · `admin`

Reboot the host. Same requirements as shutdown (`wisp-power reboot`).

- **204:** the reboot was started
- **503:** `POWER_UNAVAILABLE` — power script not configured or privilege error

---

## Discovery

Wisp instances discovered on the LAN (see [DISCOVERY.md](DISCOVERY.md)) are pushed on the `discovery` topic of `GET /api/events`: the current peer list on connect, then the full list on every change (peer appeared, peer left, avahi restart). No polling timer.

- **Payload:** bare array, sorted by `name`:

```json
[
  { "name": "Other Box", "url": "http://otherbox.local:8080", "version": "1.3.0", "host": "otherbox.local" }
]
```

The instance's own announcement is filtered out server-side. On macOS dev (no Avahi) the topic stays `[]`.

---

## Settings

### GET /api/settings · `read`

Get application settings.

- **200:**

```json
{
  "serverName": "My Server",
  "vmsPath": "/var/lib/wisp/vms",
  "imagePath": "/var/lib/wisp/images",
  "containersPath": "/var/lib/wisp/containers",
  "backupLocalPath": "/var/lib/wisp/backups",
  "mounts": [],
  "backupMountId": null,
  "backupSchedule": { "enabled": false, "time": "03:00", "destinationIds": ["local"], "retainDays": 7, "retainWeeks": 4 },
  "discoveryEnabled": true,
  "advertisedUrl": null,
  "updateChannel": "stable",
  "oidc": { "enabled": false, "issuer": "", "clientId": "", "hasClientSecret": false },
  "sshKeys": [{ "id": "…", "name": "alex@laptop", "key": "ssh-ed25519 AAAA… alex@laptop", "default": true, "type": "ssh-ed25519", "fingerprint": "SHA256:…" }]
}
```

Mounts are written through the row-scoped `/api/host/mounts` routes below. SMB passwords are never returned — each SMB mount carries `hasPassword` (boolean) instead, same as `GET /api/host/mounts`. The **OIDC client secret is never returned** — GET exposes `oidc.hasClientSecret` (boolean) only.

### PATCH /api/settings · `admin`

Update settings. Partial update — only include fields to change.

- **Body:** Partial settings object (`serverName`, `vmsPath`, `imagePath`, `backupLocalPath`, `containersPath`, `backupMountId`, `backupSchedule`, `discoveryEnabled`, `advertisedUrl`, `updateChannel`)
- **204:** saved; the new settings reach every client as `{ kind: "settings" }` on the [`changes`](API.md#changes-topic-payload) topic ([Command responses](API.md))
- **Validation:** Every field sent must be valid — nothing is coerced to a default. A key not listed above, a value of the wrong type, an `updateChannel` other than `"stable"` / `"beta"` or a `backupSchedule` key not listed below is **400** `VALIDATION_FAILED` (the body's schema). Paths must be absolute (start with `/`) and `backupMountId` must name a configured mount (or be `null`/empty to clear) — else **422** `{ error, detail }` with code `INVALID_SETTINGS`. `advertisedUrl` must be a valid `http`/`https` URL of at most 251 bytes (mDNS TXT record limit), or `null`/empty to clear — else **422** with code `INVALID_URL`. Changing or clearing `backupMountId` drops the previous mount from `backupSchedule.destinationIds` in the same write (`["local"]` when nothing else remains).
- **`backupSchedule`:** Object `{ enabled?, time?, destinationIds?, retainDays?, retainWeeks? }`, merged per-field. Any field the client actually sends must be valid — `time` matching `HH:MM` (24-hour), `retainDays` 1–365, `retainWeeks` 0–52, `destinationIds` a non-empty subset of `'local'` + the configured `backupMountId` (validated against the merged result, so swapping the mount and updating the schedule in one PATCH works) — else **422** with code `INVALID_BACKUP_SCHEDULE`. See [BACKUPS.md → Scheduled backups](BACKUPS.md#scheduled-backups).
- **`oidc`:** Refused for every caller with **403** `OIDC_SESSION_ONLY` — use `PATCH /api/settings/oidc`, which API tokens cannot reach.
- **Side effect:** A successful PATCH that changes `serverName`, `discoveryEnabled`, or `advertisedUrl` re-announces the instance's `_wisp._tcp` mDNS service (see [DISCOVERY.md](DISCOVERY.md)).
- **`updateChannel`:** `"stable"` | `"beta"` — which releases self-update offers this host. No side effect: the next update check (hourly, or `POST /api/updates/check`) reads it. See [UPDATES.md → Update channels](UPDATES.md#update-channels).
- **`containersPath`:** Optional; container storage root (exposed for scripts — the App Config UI does not edit it).
- **Mount CRUD:** Not available via PATCH /api/settings. Use `/api/host/mounts` endpoints below.
- **SSH keys:** Not available via PATCH /api/settings. Use the `/api/settings/ssh-keys` routes below.

### SSH keys · `admin`

The list in the settings record ([SETTINGS.md](SETTINGS.md), SSH keys). `type` and
`fingerprint` in the `GET /api/settings` answer are derived, never stored. Every write
is announced like `PATCH /api/settings`.

- **`POST /api/settings/ssh-keys`** `{ key, name? }` → **201** `{ id }`. **422**
  `SSH_KEY_INVALID`: the text is not one public key. **409** `SSH_KEY_DUPLICATE`: the key
  is already in the list (the detail names it).
- **`POST /api/settings/ssh-keys/github`** `{ user }` → **201** `{ added: [id…],
  alreadyListed: n, skipped: n }` (`skipped`: lines GitHub listed that are unreadable or of a
  type Wisp does not take). **404** `GITHUB_KEYS_NOT_FOUND`, **502** `GITHUB_KEYS_UNAVAILABLE`,
  **429** `RATE_LIMITED`.
- **`PATCH /api/settings/ssh-keys/:id`** `{ name?, default? }` (at least one) → **204**.
  **404** `SSH_KEY_NOT_FOUND`.
- **`DELETE /api/settings/ssh-keys/:id`** → **204**. **404** `SSH_KEY_NOT_FOUND`. It
  changes no VM.

### PATCH /api/settings/oidc · `session`

Update the OIDC / SSO configuration. Session-only: an API token of either scope gets **403** `SESSION_REQUIRED` — a token able to repoint the issuer could log itself in as a browser session (see [AUTH.md](AUTH.md) § Denied surfaces).

- **Body:** `{ enabled?, issuer?, clientId?, clientSecret? }`, merged per field.
- **204:** saved; announced like `PATCH /api/settings`.
- **`clientSecret`:** Write-only. Omit or send empty to keep the saved secret — only while `issuer` and `clientId` are unchanged. Changing either without a new `clientSecret` returns **422** `INVALID_OIDC` (the saved secret is never sent to a different provider); clearing either drops the saved secret.
- **Validation:** When `enabled: true`, the merged config must have a valid `http`/`https` `issuer`, a `clientId`, and a `clientSecret` on file, else **422** `{ error, detail }` with code `INVALID_OIDC`. Persisted to `wisp-config.json` (written `0600`).

### Certificate

The host's certificate ([CERTIFICATES.md](CERTIFICATES.md)). Every
write, and the end of every attempt, is announced as `{ kind: "certificate" }` on the
[`changes`](API.md#changes-topic-payload) topic.

- **`GET /api/settings/certificate`** · `read` → **200**
  [the record](CERTIFICATES.md#the-record): the setting without its token, the
  certificate Wisp holds and the last attempt. With no setting: `domain` `null`,
  `tokenSet` `false`.
- **`PUT /api/settings/certificate`** · `admin` `{ domain, cloudflareApiToken? }` →
  **204** once the setting is stored. `cloudflareApiToken` omitted or empty keeps the
  stored one; with none stored it is required (**422** `INVALID_SETTINGS`). The
  [checks](CERTIFICATES.md#the-certificate-setting) run first: **422**
  `INVALID_SETTINGS`, `CERTIFICATE_TOKEN_REJECTED`, `CERTIFICATE_ZONE_NOT_FOUND`;
  **502** `CERTIFICATE_DNS_UNAVAILABLE`. A save while Wisp holds no certificate for the
  saved domain (a first save, a changed domain, a token corrected after a failed
  attempt) starts the `certificate-issue` job, which clients see on the `jobs` topic; the route does not
  wait for it.
- **`DELETE /api/settings/certificate`** · `admin` → **204**: the setting, the
  certificate and its key are gone, and the apps are delivered that. **204** too when
  there was none.
- **`POST /api/settings/certificate/renew`** · `admin` → **202** the job's ack
  `{ jobId, kind, title, subject }` ([API.md → Job routes](API.md#job-routes)), the
  running job's when one runs; `done` result `{ domain, validUntil }`. **404**
  `CERTIFICATE_NOT_FOUND` with no setting.

### GET /api/host/mounts · `read`

List configured mounts (SMB + disk). SMB passwords are never returned; SMB entries carry `hasPassword` (boolean).

- **200:** Array of mount objects — see [STORAGE.md](STORAGE.md), Data model, for the field shape.

### POST /api/host/mounts · `admin`

Append one mount. **Body:** `{ type: "smb" | "disk", label?, mountPath, autoMount?, ...type-specific }`. **`id`** optional (server generates a UUID if omitted). Paths must be absolute. For `type: "smb"`, `share` is required. For `type: "disk"`, `uuid` is required; `fsType` must be one of `ext4`, `btrfs`, `vfat`, `exfat`, `ntfs3`.

- **201:** `{ id }` — the new mount's id; the mount arrives on the stream (`settings` and `host-mounts`)
- **400:** `VALIDATION_FAILED` — a missing `type` or `mountPath`, a `type` other than `smb` / `disk`, a value of the wrong type, or an unknown key
- **409:** `MOUNT_DUPLICATE` — the id, or the mount path, is another mount's
- **422:** `MOUNT_INVALID` — missing/invalid fields, among them a `share` that is not `//host/share[/folder]` after backslashes and trailing slashes are tidied ([STORAGE.md](STORAGE.md)); `POST /api/host/mounts/check` answers the same for such a share

### PATCH /api/host/mounts/:id · `admin`

Update one mount by **`id`**. **Body:** partial fields (`label`, `mountPath`, `autoMount`, and type-specific: `share`/`username`/`password` for SMB, `fsType`/`readOnly` for disk). An omitted or empty `password` preserves the stored password. `type` and `uuid` cannot be changed after creation.

- **204:** saved; announced like `POST /api/host/mounts` | **404:** `MOUNT_NOT_FOUND` | **409:** `MOUNT_DUPLICATE` — the new mount path is another mount's

### DELETE /api/host/mounts/:id · `admin`

Remove one mount from settings, unmounting it first. If it was **`backupMountId`**, that field is cleared.

- **202:** `{ jobId, kind, title, subject }` — a [job](API.md#job-routes) on `GET /api/jobs/:jobId/progress`; `done` result: `{ mounts }` — the mounts after removal | **404:** `MOUNT_NOT_FOUND` | **409:** `MOUNT_IN_USE` — in use by a container | **503 / 500:** the container list's own code (`NO_CONTAINERD`, …) — Wisp cannot tell whether the mount is in use, so it is not removed

### GET /api/host/mounts/status · `read`

Mount status for all configured mounts.

- **200:** `[{ id, label, mountPath, mounted: boolean }]`

### POST /api/host/mounts/check · `admin`

Test an SMB connection for a saved mount or ad hoc credentials.

- **Body:** `{ id?: string, share?: string, username?: string, password?: string }`
- If `id` is provided, the referenced mount (must be `type: "smb"`) supplies `share`/`username`/`password`, and any of those fields present in the body overrides the stored value — the edit form sends its unsaved share/username and omits `password` when the field is empty, so the test uses the stored password. Without `id`, the provided `share`/`username`/`password` are used as-is.
- **200:** `{ ok: true }`
- **400:** `VALIDATION_FAILED` — a value of the wrong type, or an unknown key
- **404:** `MOUNT_NOT_FOUND` — SMB mount not found (when using `id`)

### POST /api/host/mounts/:id/mount · `admin`

Mount a configured mount by settings id: an SMB share, or a removable disk (by its `uuid`, with its `fsType` and `readOnly`). Disks with `autoMount` are also mounted on device insertion.

- **204:** mounted; the status arrives on `host-mounts`
- **404:** `MOUNT_NOT_FOUND`
- **503:** `SMB_MOUNT_UNAVAILABLE` — the share could not be mounted (platform/helper error); `DISK_MOUNT_UNAVAILABLE` — the disk could not be mounted

### POST /api/host/mounts/:id/unmount · `admin`

Unmount a mount by settings id.

- **202:** `{ jobId, kind, title, subject }` — a [job](API.md#job-routes) on `GET /api/jobs/:jobId/progress`; `done` result: `{ id }` | **404:** `MOUNT_NOT_FOUND` | **409:** `MOUNT_NOT_MOUNTED`
