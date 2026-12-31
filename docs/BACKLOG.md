# Backlog

What the user has put off. Each entry is a bolded title and a sentence on what it is.
Remove an entry in the change that resolves it.

## Install, setup, updates, helpers

**A download cut by a stop leaves its tarball.** A release whose download or unpacking a
stop of Wisp cut short stays as `wisp-<version>.tar.gz` in `/var/lib/wisp/updates` until
that same version is downloaded again.

**There is no complete uninstall.** Nothing removes what an install put on a host (the
units, the helpers and their sudo rules, the container DNS stub's netplan file, the CNI
plugins and `cni-dhcp.service`), and nothing says what an uninstall would keep.

**Helper hardening leftover.** `/mnt/wisp` is writable by the deploy user, so
`wisp-mount`'s path checks can be raced by that user, which matters once the deploy user
is no longer root's equal.

**An OS upgrade runs inside wisp.service.** A forced self-update or a crash of the
backend can kill `dpkg` in the middle of an upgrade; a oneshot unit of its own, started
through one sudo rule as the updater is, would keep it apart.

**Migration history in the UI.** What an update's state migrations changed shows only in
the journal and in `config/migrations.json`.

**Back up Wisp's own configuration.** `config/` (the settings, the password's hash, the
migration ledger) is in no backup, so a lost host is set up again by hand.

**containerd's `config.toml` is edited by line.** Setup's edit sets every `gid =` line,
those of the ttrpc and debug sockets too, where an edit that understands TOML would set
only the gRPC socket's.

**ifupdown hosts.** Setup refuses a Debian host whose network ifupdown runs, as Debian's
own installer leaves it; ifupdown is the next network tool to support, ahead of
NetworkManager and plain systemd-networkd.

## Networking: addresses, DHCP, mDNS, bridges

**Two containers of the same name on two Wisp hosts get the same address.** The DHCP
client identity comes from the container's name, not its MAC, so on one LAN both are
given one address; a part of the host's own in the CNI container ID would keep them
apart, at the cost of one new lease for each container.

**A container's DHCP lease is never released to the LAN's server.** At a container's
delete `cni-dhcp` fails to send the release because the interface is already gone, so
the server keeps the lease until it expires.

**Stuck-probe recovery misses removals outside Wisp.** When avahi and systemd-networkd
restart together, as after an unattended upgrade, every `.local` name Wisp publishes can
stay dead until Wisp next removes an interface; committing again a group that is still
registering after about 10 s is the first fix to try.

**A timed-out avahi registration is never retried.** A name whose registration ran out
of time while avahi hung stays unpublished until the container's address changes, its
Local DNS is toggled or avahi restarts.

**avahi `deny-interfaces` for `veth*` and `vnet*`.** Avahi publishes the host's name on
every container and VM interface, which only a change to `avahi-daemon.conf` itself
would stop.

**`br0` floods tagged VLAN frames to every workload.** With VLAN filtering off on the
bridge, a workload behind a trunk uplink can join any VLAN the trunk carries; filtering
with the ports on PVID 1 untagged, and explicit memberships for VLAN bridges, would
isolate them.

**`cni-dhcp` keeps running the old plugin binary after a CNI plugin upgrade.** Setup
leaves the daemon running, because a restart would forget the leases of the running
containers, so a fix in the `dhcp` plugin waits for the next reboot.

**VMs and containers do not get the uplink's jumbo MTU.** The bridge takes the uplink's
MTU but each workload's interface joins at 1500, so larger frames between a workload and
the LAN or the host do not pass.

**A paused container's stats stream has no local name.** While a container's task was
paused its stats stream sent no `.local` name; whether the name also stops resolving,
and does so during a backup's own pause, is not known.

## VMs and first boot setup

**A disk libvirt gives to root is unreadable to Wisp.** With `remember_owner = 0`
libvirt leaves a stopped VM's disk to `root:root`, so its size, backup and resize fail
until setup runs again, and an image attached from the library stays root's.

**A guest's hostname does not follow its VM's name.** The user's direction is one rule,
the hostname is the VM's name: no stored hostname, and a rename rebuilds the seed
without running first boot setup again; a VM's name may hold characters a hostname may
not.

**A late USB hot-unplug is never re-read.** A device the guest releases after the detach
has returned stays listed until a reload, because nothing listens for libvirt's
`DeviceRemoved`.

**Live VM memory growth.** A running VM's memory cannot grow past its size at boot;
headroom above it, driven by the virtio balloon or virtio-mem, would allow it without a
restart.

**Adopt kept VM disks at create.** After *Delete VM, keep disks* the name is refused and
a kept disk returns only by moving it into the library by hand; the create form could
offer the kept disks of that name.

**A start during a stop's wait can fail the stop with a false `VM_STOP_TIMEOUT`.** A VM
that goes off and is started again before the list is read is never seen off, so the
stop's job fails at its 5 min limit though the guest did shut down.

## Containers and apps

**A run is not followed again when containerd is down at Wisp's start.** Runs are
matched with their tasks once, at the start, so with containerd down then a run that was
on stays recorded as on, cannot be stopped and is never removed, until Wisp restarts;
matching them when containerd connects would close it.

**A start with a large input can time out in the Run dialog and still start.** The
server reads each staged archive a second time to check it, which for several GB
outlasts the browser's 45 s wait, so a retry makes a second run; checking the archive as
it arrives removes it.

**A run cannot write where it starts when the image reaches a folder by a link of its
own.** A `WORKDIR` that enters a runner's folder through a symbolic link in the image is
made as root inside it; the user does not want a check of the image's links, so a fix
has to come from another angle.

**A run has no console.** A shell in a run from the browser, as a container's Console
tab gives, would serve an interactive session on a project folder.

**A container's folder mount takes only a zip.** The user wants `.tar.gz` for a
container's folders too, as a runner's have both ways, and nothing downloads a
container's folder.

**A Samba server run as a Wisp container never answers SMB.** `dperson/samba` and
`ghcr.io/servercontainers/samba`, run as root, accept the connection and the negotiate
and then never reply; the cause is unknown.

**Old versions of an uploaded image pile up.** Nothing removes an image that `wisp
images push` has superseded; the user's direction is that cleaning is by hand for now,
and the idea put off is that an upload removes the unused older versions under
`localhost/`, keeping the two newest for a rollback.

**Image updates do not show what they changed.** The user's direction is to think the
image update over as a whole: an image updated within about the last hour carries an
"Updated" badge, from what the server stores.

**Container autostart does not run when containerd connects after Wisp started.** The
autostart pass runs once, at Wisp's start, so with containerd down then its containers
stay stopped.

**Optional SSO on Caddy hosts (Pocket ID).** A switch on each host of the Caddy app puts
it behind a forward-auth gateway run as a Wisp app; the gateway is the open choice,
Tinyauth (rules by group, no bearer tokens) or oauth2-proxy (bearer tokens, weaker
groups for each app), and an agent may not set the switch.

**Per-container seccomp opt-out.** A field in the container's record, without a UI,
would turn the default seccomp profile off for an image that needs a system call it
blocks.

**containerManager's smaller duplicates.** The manifest walk is written twice, a
progress callback has two names, the macOS stub imports from `../linux/`, and some
files, mostly those same shared ones, are off the `containerManager*` naming; planned
for after the 3.1.0 release.

**containerApps' duplicates.** The backend's and the frontend's app registries both hold
each app's label, description, default image and `allowCustomImage`, and four modules
rename `createAppError`; planned for after the 3.1.0 release.

**A container that exits while its lock is held keeps its run open.** An exit during a
backup, a save or a mount operation leaves the run without an end time, and its last
line unshown, until the next start.

**Reload failure detail may echo secrets.** `APP_RELOAD_FAILED` carries the app's own
error lines to the UI and MCP, where an app that prints a token would show it.

**Containers on macOS through Apple's `container` CLI.** A macOS implementation of
containerManager on that CLI, with host port publishing and Bonjour names in place of
LAN addresses, would make the Containers tab work on a Mac.

**A container that crash-loops reads stopped with a pid.** Between two attempts of its
restart policy a container was read as `state: stopped` with a `pid`, and whose pid it
is has not been looked into.

## Backups

**Restore in place can't repair a container whose `container.json` is missing or
corrupt.** The restore looks the container up in a list that skips it, and its safety
backup reads the same file, so only a restore as new works.

**VM backups include vTPM (swtpm) state.** A restored VM starts with an empty TPM,
because its state under `/var/lib/libvirt/swtpm/` is root's; a privileged helper would
copy it into the backup and back.

**A rename leaves the workload's backups under its old name.** The renamed workload's
page shows no backups, and the Backups view lists them under a workload that no longer
exists.

## Host, storage, stats

**The first figures after a pause in watching are an average over it.** A page opened an
hour after the last one closed shows, for one tick, rates averaged over that hour.

**A hung CIFS mount blocks Node's filesystem calls.** About four reads held by a share
that does not answer (a backup destination, the mount sizes, a mount's content, a
container start's source check) stall all of Wisp's file access.

**Hardware temperature reads may wake disks.** With the `drivetemp` driver loaded, the
reading every 5 s can keep a SATA disk out of standby.

**host and storage's smaller duplicates.** `unmountSMB` and `unmountDisk` are twins, and
every caller renames the two facades' generic exports (`start`, `stop`, `getDevices`,
`onChange`, `refresh`); planned for after the 3.1.0 release.

## Frontend

**Sidebar: manual within-section workload ordering.** A third sort beside alphabetical
and running first, its order stored on the section assignments so that everything that
lists workloads shares it.

**Two tabs can exhaust HTTP/1.1's six connections.** Two tabs on pages with several
streams hold all the connections a browser allows one server over plain HTTP, and every
other request waits until a stream closes.

**A card's lock says why only on hover.** The reason is a tooltip, which a phone never
shows.

## Backend robustness and outbound requests

**Other wraps pass an inner Wisp error's message as its raw cause.** Some wraps, such as
the restore's copy failure in `vmManagerBackup.js`, hand on an inner Wisp message as a
tool's text, so it is redacted like one.

**Watchdogs fire up to 15 s late.** `createStallWatchdog` checks every quarter of its
limit, at most every 15 s, so a 60 s limit can end at 75 s.

## Checks, tests, development

**A helper refusal test can hit the 10 s test timeout under load.**
`wisp-mount.test.js`'s "a credentials file of another user is refused" timed out once in
a full `npm run check` and passed alone.

**The source checks read code with a hand lexer.** `check-imports`, `check-fences` and
`check-error-messages` can misread text as code or miss code, and should read a real
parse as `check-exports` does; a frontend import of a name that does not exist is caught
only by the build, which `npm run check` does not run.

**Unused exports in `backend/src` and `shared/` are not checked.** `check-exports`
covers `frontend/src` alone, since the backend's facades and dynamic imports have to be
followed first.

**macOS dev backend sometimes ignores SIGTERM.** A backend started with `nohup node
src/index.js` sometimes outlives `kill`, for a reason not looked into.

**No check sees the manager members a migration reads.** A misnamed `ctx.vmManager.X` or
`ctx.containerManager.X` in a new migration fails the host's update, which then rolls
back.

**A unit test failed once and could not be made to fail again.** `npm run check` failed
once in the test step with no code change and its test's name was not kept, likely a
test that depends on timing under load.

**The import check misreads a name that begins with `import`.** `check-imports` takes
such a name in an export list or a destructured dynamic import for an import it cannot
read.

## To verify

Read from the code while the docs were checked against it, and reproduced by no one.

**Restore in place acts on the manifest's name.** The lock, the checks and the safety
backup use the name in the request, and the restore uses `name` from the backup's
manifest, so an edited manifest could replace another container.

**Emptying a mount is an `agent` route.** `POST …/mounts/:mountName/init` empties a
mount's data for an `agent` token while `DELETE …/data` asks for `admin`, and `init` never
checks `sourceId`, so on a Storage mount it acts on `files/<name>` on the host.

**A bridge a runner uses can be deleted.** `networkBridgeUsage.js` counts VMs and
containers and not runners.

**A backup to an adopted drive that is not mounted is not refused up front.** Where the
mount point is writable the backup could land on the host's own disk.

**An MCP tool's example image names a private registry.** The description of
`deploy_container` (`lib/mcp/tools/containerAgentTools.js`), which every MCP client reads,
uses a real private host as its example.

**A password with a space at an end is refused at sign-in.** `setPassword` trims and
`verifyPassword` does not.

**A restore in place can leave two containers with one MAC.** The archived record brings
its MAC back, which another container may have taken since.

**A Secure Boot VM reads back as plain `uefi`.** Create never writes `secure='yes'`.

**Starting a paused VM fails inside the job.** It ends with `LIBVIRT_ERROR` where the
request should answer 409.

**An edited VM adapter without `source` gets no default bridge.**

**A `windows-11` VM created without `disk` gets a VirtIO disk.** Its profile asks for
SCSI.

**The container network panel says the DHCP lease follows the MAC.** It follows the
container's name (`ContainerNetworkGroup.jsx`).

**An unknown app's page offers saves the server refuses.** The page shows the Environment
group, and `editContainerConfig` refuses `envPatch` and `mounts` for any `metadata.app`.

**A damaged VM backup manifest is called "made by an older Wisp".** `readBackupDomain`
gives that message whenever `vmName` or `vmBasePath` is missing.

**Light theme: the running colour on the sidebar is 4.40:1.** `status-running` on
`surface-sidebar` is under the 4.5:1 that `FRONTEND-RULES.md` asks for, and the comment in
`index.css` that calls muted text the floor is wrong with it.

**Three VM values libvirt or QEMU may refuse.** `cpuMode: "qemu64"` is written in a form
libvirt refuses, `machineType: "i440fx"` is not a QEMU machine name, and the cloud-init
network section is written into user-data.

**Three exports nothing reads.** `RESTART_FIELDS` in the container manager,
`allowCustomImage` in the backend's app registry, and `answerQuery` in the DNS forwarder.
