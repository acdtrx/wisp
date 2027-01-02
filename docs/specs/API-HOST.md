# API — Host, storage and settings

The host's identity, figures and hardware, its updates, power, VLAN bridges, storage
mounts, the settings and the certificate. The routes, their access levels, bodies and
answers are the schemas' (`routes/host.js`, `updates.js`, `mounts.js`, `settings.js`,
`sshKeys.js`, `certificate.js`); access levels, errors, command responses, jobs and the
events stream are [API.md](API.md)'s. This file holds what those do not show.

## Host

- **`GET /api/host`** is who the host is. The libvirt and QEMU versions are `null` while
  libvirt is not connected. `canRunVms` is whether the host has `/dev/kvm`, without which
  no VM starts. `primaryAddress` is the first IPv4 address that is neither loopback nor
  link-local.
- **`GET /api/host/stats`** is one sample of the [`stats` topic's
  payload](API.md#stats-topic-payload), for a client that holds no stream open. Its rates
  are measured for the request, which takes about 250 ms.
- **`GET /api/host/hardware`**: [HOST-MONITORING.md](HOST-MONITORING.md#hardware).
- **`GET /api/host/bridges`** lists the default bridge first (`WISP_DEFAULT_BRIDGE`, else
  the one that holds the host's default route) and libvirt's `virbr*` last.
- **`GET /api/host/gpus`** lists the render nodes a container can be given: Intel's and
  AMD's only, because an NVIDIA GPU needs its own container toolkit. A host with none
  answers an empty list.
- **USB devices and disks** each have a snapshot and a stream (`/api/host/usb`,
  `/api/host/disks`, each with `/stream`). The stream sends the whole list when it opens
  and at each change. What a disk entry means: [STORAGE.md](STORAGE.md#detected-drives).
- **Power off and restart** answer `204` once the host was told.

## Overview

`GET /api/overview` is the whole deployment in one answer: what runs here and at which
address. It is what MCP's `get_deployment_overview` returns and what `wisp overview`
prints. It is complete or it is the error of the read that failed, and no secret is in it.

- A broken container or runner has its `name`, the state `broken` and `error` alone.
- A container's `ip` is its address while it runs, else `null`. One that is off carries
  `lastKnownIp` instead: its last lease, an address another machine may hold by now.
- A VM's `ip` and `guestHostname` come from the guest agent: `null` without it, or while
  the VM is off.
- A runner's `runsOn` is its runs that are on, newest first; a run's `ip` is `null` until
  it is `running`.
- `certificate` is the one Wisp holds, or `null`. Every Caddy site is under its `domain`.

## Updates

How each works: [HOST-MONITORING.md](HOST-MONITORING.md#os-updates) for the OS packages,
[UPDATES.md](UPDATES.md) for Wisp.

- **`POST /api/host/updates/check`** is a shared job, result `{ count }`, and the only
  route that starts a check. `GET /api/host/updates/packages` reads what the last one
  found and starts nothing, so that a `read` token starts no job; before any check its
  `checkedAt` is `null`.
- **`POST /api/host/updates/upgrade`** is a job, result `{ ok: true }`. Each line apt
  prints is a progress event, step `upgrading`, in its `detail`.
- **`GET /api/updates/status`** is the last check for a new Wisp, `lastError` included.
  The channel is not in it: it is a setting ([UPDATES.md](UPDATES.md#update-channels)).
- **`POST /api/updates/check`** checks now. Every check, a failed one and the hourly one
  included, is recorded in the status and announced as `wisp-update`.
- **`POST /api/updates/install`** is a job, result `{ targetVersion }`, with the steps
  `download`, `verify`, `extract` and `restarting`. Its stream may end before `done`,
  because the update stops the backend: a client has finished waiting when `GET /api/host`
  answers the target's `wispVersion`. The refusals, and what `force` overrides:
  [UPDATES.md](UPDATES.md#the-install).

## VLAN bridges

A managed bridge puts VMs and containers on a VLAN. The host tags the traffic, and the
guests attach to the bridge untagged.

- The name is made from the parent and the VLAN id: `br0` and 10 make `br0-vlan10`.
  Interface names have 15 characters at most, so a long parent name is refused.
- A parent is a bridge that is not VLAN-tagged itself and has a member that is not a VLAN:
  a VLAN on a VLAN is refused. `eligibleParents` lists those that qualify.
- A bridge is a netplan file of Wisp's own, and the list is read from those files. One
  whose file is there and whose device is not has `present: false`.
- Create and delete are checked at once, then run as jobs. A create's result is `{ name,
  baseBridge, vlanId, vlanInterface, present }`, and a delete's `{ name }`. A delete is
  refused with `NETWORK_BRIDGE_IN_USE` while a VM, a container or a runner is on the bridge, and
  with the read's own error when Wisp cannot tell.

## Mounts

The mount object and what a mount does: [STORAGE.md](STORAGE.md).

- **Add.** The client may give the `id`; the server makes one otherwise. A present drive
  added with `autoMount` is mounted at once; when that fails the save stands and the
  failure is logged.
- **Edit.** The type and a drive's UUID never change. An omitted or empty `password` keeps
  the stored one. An edit remounts nothing.
- **Remove** is a job, result `{ mounts }`, those left. It unmounts, removes the empty
  folder and drops the entry, which goes even when the unmount fails. When it was the
  backup mount, `backupMountId` is cleared, as a save would ([Settings](#settings)). A
  mount in use is refused ([STORAGE.md](STORAGE.md#what-uses-a-mount)).
- **`status`** says which mounts are mounted. **Mount** answers `204` once mounted, and
  **unmount** is a job, result `{ id }`.
- **`check`** tests an SMB share and leaves nothing mounted. With an `id`, the fields sent
  replace the stored ones for the test, so an edit form is tested before it is saved, with
  the stored password when none is typed.

## Settings

- **`GET /api/settings`** never carries a secret: a mount has `hasPassword` and `oidc` has
  `hasClientSecret`. API tokens, the certificate setting and the home page are not in it.
- **`PATCH /api/settings`** takes the fields to change, and `backupSchedule` is merged per
  field. Each value sent must be valid, and the result is checked as a whole: one request
  can set another backup mount and a schedule that names it. The values' rules are in
  `backend/src/lib/configSchema.js`.
- Changing or clearing `backupMountId` takes the old mount out of the schedule's
  destinations; `local` remains when nothing else does.
- A save of `serverName`, `discoveryEnabled` or `advertisedUrl` announces this Wisp again
  on the LAN. Null or an empty string clears `serverName`, `advertisedUrl` and
  `backupMountId`.
- Mounts, SSH keys, the certificate and `oidc` have routes of their own.
- **`PATCH /api/settings/oidc`** is a `session` route. Why, and when the client secret has
  to be sent again: [AUTH.md](AUTH.md#oidc--sso-login).

### SSH keys

The list is in the settings ([SETTINGS.md](SETTINGS.md#ssh-keys)); each key's `type` and
`fingerprint` are worked out at each read. The import from GitHub answers the ids it added
and how many keys it left out: `alreadyListed`, and `skipped` for those it could not read
or whose type Wisp does not take.

### Certificate

What the setting, its checks and the job do: [CERTIFICATES.md](CERTIFICATES.md).

- **`PUT`** answers once the setting is stored. The job it may start shows on the `jobs`
  topic, and the route does not wait for it. An omitted or empty token keeps the stored
  one.
- **`DELETE`** answers `204` with no setting too.
- **`renew`** answers the job's ack, the running job's when there is one; result `{
  domain, validUntil }`.

## Discovery

The `discovery` topic carries the peers [DISCOVERY.md](DISCOVERY.md) describes, `{ name,
url, version, host }` each, sorted by name. There is no route for them.
