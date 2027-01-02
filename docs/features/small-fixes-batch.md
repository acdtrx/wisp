# A batch of small fixes from the backlog

Eight fixes, each small and unrelated to the others. Build them as one commit each, in
this order, and remove each one's entry from `docs/BACKLOG.md` with it (the title to look
for is given). An investigation read each of them on `main` at `da2027ea`; its findings
are below with file and line, as a start, not as the design.

The specs are written on this branch already (`git show HEAD`): `CUSTOM-APPS.md`,
`API-CONTAINERS.md`, `BACKUPS.md`, `CONTAINERS-NETWORK.md`, `UI-CONTAINER.md`, and the
token table of `docs/FRONTEND-RULES.md`. Do not edit them; report a sentence the build
shows wrong or missing, with the words.

## 1. An unknown app's container is a plain container

Backlog: "An unknown app's page offers saves the server refuses".

A container whose `metadata.app` names an app this Wisp has no module for is shown as a
plain container (`ContainerOverviewPanel.jsx:111`): Environment, Storage, no Eject. Its
mount routes work, since they test `getAppModule` (`containerApps/index.js:174-200`), but
an env edit is refused with `APP_CONFIG_ONLY` "eject first"
(`containerOperations.js:379`, which tests `metadata.app` alone), and the page has no
eject.

What changes: an app with no module owns nothing, in every route: env and mounts are
edited as any container's.

Beside it, and part of this fix: for an unknown app `maskContainerConfigSecrets` returns
`metadata.appConfig` unmasked (`containerApps/index.js:66`), so a `read` caller is shown
whatever secrets that app stored, and the app's secret files stop being write-only. What
changes: a container of an unknown app shows its app config to no caller, and no route
gives out a secret that the known app would have masked. Say in the report what is still
readable and why that is right.

## 2. Two status colours under the contrast rule, in the light theme

Backlog: "Light theme: the running colour on the sidebar is 4.40:1".

`docs/FRONTEND-RULES.md` asks every text and status token for 4.5:1 on each of the four
surfaces. In the light theme `status-running` (`#21813f`) is 4.40 on the sidebar and 4.28
on its own wash, and `status-transition` (`#0fa396`) is 2.81 to 3.13 on every surface. The
user wants both tokens fixed, for their icons as for their text.

What changes: the light values of the two tokens meet the rule on every surface they are
used on, their own wash included where text is set on it, with the least change of hue
that does. The investigation computed `#1e7d3c` for running (4.64 sidebar, 4.52 on the
wash, 5.18 card); compute your own for both and put the ratios in the report. The dark
theme already passes: leave it. Correct the comment at `frontend/src/index.css:58-59`
(three surfaces, "muted is the floor"): it is wrong on both counts. If a test or a check
can hold the ratios, add it; if that takes more than a small script, say so and leave it.

## 3. A stop that misses the off state

Backlog: "A start during a stop's wait can fail the stop with a false `VM_STOP_TIMEOUT`".

`watchForVmOff` (`backend/src/lib/vmOperations.js:145-168`) resolves only when a VM list
read shows the VM off. A start accepted between libvirt's stopped event and that read
means the list never shows it off, and the stop job fails after 5 minutes though the
guest shut down. What changes: the stop also ends when libvirt reports this VM stopped
(`subscribeVMStopped` in `vmManager/index.js`).

## 4. A pid only for a process that runs

Backlog: "A container that crash-loops reads stopped with a pid".

An exited task stays in containerd until the next start, and the reads report its pid
whatever its status (`containerManagerList.js:413` and `:132`,
`containerManagerStats.js:28`), so a stopped container has the pid of a process that is
gone; the CLI prints "stopped (pid 12345)". What changes: a container has a pid only
while its process runs, by one rule the three reads share. Look at what else reads that
pid (`pendingRestartInForce` checks `/proc/<pid>`) and say whether it was wrong too.

## 5. An app's reload error shows no secret Wisp knows

Backlog: "Reload failure detail may echo secrets".

`APP_RELOAD_FAILED` carries the app's own output (`containerApps/index.js:45-56` and
`:424`) to the page, the CLI, `agent` tokens and the MCP tool `update_app_config`, and to
the journal (`appErrors.js:232`, `hostCertificate.js:119`). `redactCause` masks paths and
UUIDs only. What changes: every secret value Wisp holds for that container is masked in
that text wherever it goes, the journal included: secret env values, the app config's
secret values (what the app's `maskSecrets` removes), and the contents of its secret
files, from the config being saved and from the one it replaces. Mask before the text is
cut to length. A value too short to be a secret (a few characters) would mask ordinary
words: choose the floor and report it. Report what this cannot catch.

## 6. A backup to an adopted drive mounts it, or is refused

Backlog: "A backup to an adopted drive that is not mounted is not refused up front".

`resolveBackupDestinations` (`backend/src/lib/backupDestinations.js:38-56`) mounts an
`smb` destination that is not mounted and refuses with `BACKUP_MOUNT_FAILED` when it
cannot; a `disk` one it takes as it is, so the job starts and fails on the folder. What
changes: a drive is treated as a share is: mounted when it is not
(`mountDisk(uuid, mountPath, { fsType, readOnly })`), and `BACKUP_MOUNT_FAILED` in the
request when that fails, the drive being away included. A manual backup, the nightly run
(which a destination that cannot be mounted ends, as a share does today) and a restore in
place's safety backup all follow. The message names the drive and says what to do.

## 7. A new container's MAC is one no other container has

Backlog: none; the user assumed it was so.

`generateContainerMac` (`containerManagerNetwork.js:19`) draws `52:54:00` plus three
random bytes and checks nothing. What changes: a MAC Wisp draws for a container (at
create, at a restore as new, wherever else it draws one) is one that no other container's
record holds. A MAC typed by hand stays unchecked: that is the operator's. VMs are out of
scope.

## 8. A container's run ends when its process does

Backlog: "A container that exits while its lock is held keeps its run open".

`handleContainerExit` leaves the run open when the container's lock is held
(`containerManagerRestartPolicy.js:136-164`), on the assumption that the lock's holder
runs `cleanupTask`; a backup past its start, a zip extract, a file upload, a config or app
save, a certificate delivery and an image update never do. The Logs tab then shows a
green dot on a stopped container, no end time and no exit code, holds back a last line
with no newline, and the next start closes the run with the start's time.

What changes: the run is closed once the lock is free, unless a newer task runs by then,
with the moment the process ended as its end, and its exit code. A run whose process
ended while Wisp was down is closed when Wisp starts, by the same rule (with the start's
passes waiting for containerd as they do: `backend/src/lib/containerBootSteps.js`). The
restart policy's own behaviour stays as it is.

## Done

- A test for each, that fails on `main`.
- `npm run check` passes.
- One `CHANGELOG.md` Bug Fixes line each under the top dated section, but 7, which needs
  none.
- Do not deploy and do not ssh to any host. Where a fix can only be shown on Linux, say
  what a check on a host should do.
