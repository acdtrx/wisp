# Changelog

## 2027-01-02

### New Features
- **A VM's machine and CPU model are no settings** — every VM is made on Q35 with the host's CPU, and Expert settings has no CPU model any more: one of its three choices made a VM libvirt refuses. A create or an edit that sends `cpuMode` or `machineType` is refused as any unknown key is. A VM that has another keeps it, and its page names it; `GET /api/vms/:name`, MCP `get_vm` and `wisp vms show` carry the name of its CPU model (`cpuModel`).
- **After `wispctl password`, restart Wisp** — Wisp now reads the password when it starts, and no longer at every request, so a password set with `wispctl password` holds, and ends every session, from the next start: `wispctl.sh svc restart`. It held at once before. The command says so when it wrote one. A change from the page still holds at once.

### Bug Fixes
- **The router is told when a container or a run gives its address up** — a stop, a delete and a run's end asked for the DHCP release after the interface was gone, so it was never sent and the address stayed taken on the router until the lease ran out. The release is now sent first.
- **A read-only drive is refused as the backups' second destination** — a drive set read-only, or an NTFS one, could be chosen, and every backup to it failed when it came to write. The drive that takes the backups cannot be made read-only either.
- **No text on the page is fainter than the muted grey** — a Home group's count, the left panel's "Drag a workload here" and the reasons of a needed reboot were set with opacity, under the contrast the other texts keep.
- **One runner whose `runner.json` cannot be read no longer takes the others with it** — a damaged or unreadable file failed the runner list, and with it the left panel's runners and the deployment overview, and the error could quote the file, secrets included; a run's `run.json` did the same. The runner is now listed as `broken` with the reason, its runs go on and can be read and stopped, and it can be deleted; repaired by hand, it is a runner again with no restart. While one is broken, the removal of a bridge or an image is refused and names it. A run whose record cannot be read is left out of the lists, and goes with its runner. `GET /api/runners` and `/api/overview` carry `state` and `error` on a broken runner's row.
- **One container whose `container.json` cannot be read no longer takes the others with it** — a damaged or unreadable file failed the container list, and with it the left panel, Home, autostart, the nightly backup and the delivery of the certificate, and the container could not be deleted. It is now listed as `broken` with the reason, everything else goes on past it, and it can be deleted and restored from a backup; repaired by hand, it is a container again with no restart. While one is broken, the removal of a host mount, a bridge or an image is refused and names it, as Wisp cannot tell what it uses. `GET /api/containers` and `/api/overview` carry `error` on its row.
- **A file mount takes a file of up to 1 GiB** — the upload is written into the mount's file before the answer, so a file of several GB could outlast the wait of the page or the CLI and still land. A larger file is now refused with `UPLOAD_TOO_LARGE`, by the page before it is sent.
- **A page's error goes when its source is back** — a VM, container or backup list opened while libvirt or containerd was away kept its error after they returned, until a retry by hand. The first good state after an error is now read.
- **A renamed VM or container keeps its backups** — a backup was its folder's name's: after a rename the Backups page showed it under a deleted workload, a container could not be restored in place from it, the scheduled retention never pruned it, and a workload made later under the old name took it over. A backup now records the id of its workload and follows it; one made before this update still goes by name. `GET /api/backups` and `/api/container-backups` say whose each backup is (`workload`) and take no name filter any more, and `POST /api/container-backups/restore-in-place` takes the container to restore over (`container`, required) beside the backup's folder `name`.
- **A start whose runner was replaced during its upload is refused** — with the runner deleted and another made under its name while an input came in, the start answered as accepted and the run then failed with "could not be unpacked", its files gone with the first runner. It now answers `RUNNER_NOT_FOUND`, as when the runner is only deleted, and makes no run.
- **A start with a malformed archive is refused, never accepted to fail later** — an archive with something after its end could pass the check and then fail to unpack, depending on how fast it was read. Only zero bytes may follow an archive's end now, which every ordinary `tar` keeps to: anything else, a second archive joined to the first included, is `RUNNER_INPUT_INVALID`. So is an entry with a path or a link target no system can make, and the longest path is 3840 bytes, which leaves room for the run's folder.
- **A start with a large input answers once its upload is in** — Wisp read each archive a second time before it answered, so for an input of several GB the Run dialog said the server did not answer, the run started anyway, and a retry made a second one. `wisp runners run` gave up after 30 s. Each part is now checked as it arrives.
- **A containerd that comes up after Wisp is caught up with** — with containerd down when Wisp started, containers with autostart stayed stopped, a container an interrupted backup had paused stayed paused, and a run cut while it started stayed `starting`, until Wisp was restarted. Wisp now does all of that once, when containerd first answers, and leaves alone what was started, stopped or begun meanwhile. A later restart of containerd starts nothing.
- **`wispctl password` refuses to run as another user** — run with `sudo`, it left a password file only root could read, and Wisp's next start stopped on it. It now says to run it as the user Wisp runs as.
- **A refused console request no longer holds its connection** — Wisp answered a console request without a valid session and never hung up, so anything on the network could use up the server's connections without signing in, and a stop of Wisp then waited its full 10 s and ended with an error.
- **A sign-out ends the session on the server** — it only cleared the browser's cookies, so a copy of the session cookie went on working for up to 7 days. Wisp now keeps the sessions that exist, by the hash of their token, in `config/sessions.json`: a sign-out removes its session, so every copy of its cookie is refused, a restart of Wisp included, and its open streams and consoles are closed. Other browsers stay signed in. A damaged sessions file signs everyone out and never stops Wisp from starting. **The update signs every browser out once**: the cookies of the release before name no session, so sign in again. API tokens go on working.
- **A sign-out that did not hold says so** — the login page says what went wrong when Wisp could not record the sign-out or did not answer it, where it always said "You are signed out.".
- **A password change with a frozen tab open does not restart Wisp** — a stream whose client had stopped reading was ended but stayed open, and the next writes to it ended the process. The same went for a run or a job that ended while such a tab followed it.
- **Nested virtualization off means off** — every guest had the host processor's virtualization feature whatever the switch said, since a VM has the host's CPU whole. The setting is now written into the VM either way, as the host's own feature: `vmx` on Intel and `svm` on AMD, where on asked for Intel's on any host. **The update turns it off in every VM that has the host's CPU and was never switched on**: a guest that runs VMs of its own (or Docker Desktop, WSL 2, Hyper-V) loses that at its next stop and start, until Nested virtualisation is turned on in Expert settings. A VM that had it on keeps it, and no VM is marked as needing a restart. A backup made before this version has neither, so a VM restored from it has it on, as its guest had.
- **An edit keeps a VM's CPU as it is** — a change of the cores or of nested virtualization rewrote the whole processor of a VM made outside Wisp, and lost its model.
- **Secure Boot is asked for by name** — a VM with Secure Boot was given the first firmware file whose name fits, and libvirt's reading of that path decided whether it was enforced; Wisp now asks libvirt for Secure Boot with Microsoft's keys enrolled. Turning the Windows tuning on or off keeps what Secure Boot needs.
- **A start of a paused VM is refused at once** — it was accepted, and its job failed with a libvirt error; the answer is now `VM_ALREADY_RUNNING`, and says to resume it.
- **A VM adapter saved without a bridge joins the default one** — as one does at create, and is refused the same way on a host with no bridge.
- **A VM adapter saved without a model is VirtIO** — as at create; an edit that left the model out gave the adapter libvirt's default, an emulated card.
- **A change of a VM's operating system keeps its clock's timers** — it replaced the whole clock setting, so a VM made outside Wisp lost the timers it was defined with. It now changes the clock's offset and the Hyper-V timer alone.
- **A Windows 11 VM created without `disk` gets a SCSI disk** — the disk made by default was VirtIO, where the profile asks for SCSI.
- **The first save of a first boot setup does not run it again** — the seed's instance id took in the first adapter's MAC only from the first save after the create, so a save with nothing edited gave the guest its whole setup to run once more. The id has the MAC from the create on, and the network section cloud-init never read is gone from the seed. A setup made by an earlier Wisp runs once more after its next save.
- **Emptying a mount takes an admin token** — `POST …/mounts/:mountName/init` emptied a Local mount's folder for an `agent` token, which is refused the data's delete. It is `admin` now, and a Storage mount is refused (`CONTAINER_MOUNT_TYPE_MISMATCH`) where it made an empty folder on the host.
- **A container's restore in place acts on the container it was asked for** — the restore took the container's name from the backup's manifest, so an edited backup could replace another container. A backup that is not that container's is now `BACKUP_INVALID`.
- **A password keeps a space at its ends** — a password changed in the page, or set at `wispctl password`'s prompt, lost the spaces at its ends and was then refused as typed.
- **A bridge a runner is on cannot be deleted** — the delete was refused for VMs and containers only, and the runner's next run failed at its network.
- **A VM backup with a damaged manifest says so** — it was called a backup made by an older Wisp, with the advice to back the VM up again.
- **The container MAC field's hint is right** — it said the DHCP lease follows the MAC address; the lease follows the container's name.
- **MCP `deploy_container`'s example image** names `registry.example.com` in place of a private registry.
- **A container of an app this Wisp does not have is edited as a plain one** — its page offers its environment and storage, and a save of the environment was refused with `APP_CONFIG_ONLY`, "eject first", where the page has no eject. Its stored app config, secrets included, was also answered as it is; it is now in no answer, and the files that app kept secret stay write-only.
- **The status colours can be read in the light theme** — as text and as icons, the running green was under the 4.5:1 contrast Wisp asks for in the left panel and on its own badge, the "shutting down" teal under it everywhere, and the warning amber and the error red on their own badges. Each is a shade darker; the dark theme is as it was.
- **A VM started again right after its guest shut down no longer fails the stop** — Wisp looked for the VM in its list of states, which could miss the moment it was off, and the stop then ended after 5 minutes with `VM_STOP_TIMEOUT`.
- **A stopped container has no pid** — one whose process had ended by itself, as between two restarts of a crash loop, was answered as `stopped` with the pid of the process that was gone, and `wisp containers show` printed it. A pid is now that of a running or paused process, or `null`.
- **An app's refusal of its config shows no secret** — what the app printed went to the page, the CLI, agents and the journal as it was, a password or a key in it too. Every secret value Wisp holds for that container, of the config being saved and of the one it replaces, is now `<secret>` there; one under 6 characters is left, since it is as likely a word.
- **A backup to an adopted drive mounts it, or is refused** — with the drive not mounted the backup started and then failed on its folder, or could land on the host's own disk. A drive is now treated as a share is: the backup, the nightly run's and a restore's included, mounts it, and when it cannot, the drive being away included, answers `BACKUP_MOUNT_FAILED` at once, naming the drive and what to do.
- **A nightly backup goes on without a share or a drive it cannot mount** — one such destination ended the whole run, and no container got its copy on the others. It is now left out, with one line in the journal, and the run ends only when none is left.
- **A container's run ends when its process does** — a container that exited during a backup, an upload, a save or any other operation on it, or while Wisp was down or had lost containerd, kept its last run open until its next start. The run is now closed as soon as that operation ends, or when containerd next answers Wisp, with the exit code and the moment the process ended, and an open Logs tab shows it at once.
- **A failed or cut update download leaves no file** — a release whose download or unpacking failed, or was cut by a stop of Wisp, left its tarball in `/var/lib/wisp/updates` until the same version was downloaded again. What a download wrote now goes when it fails, and a tarball a stop left goes at Wisp's next start.
- **A `.local` name avahi did not take in time is tried again** — a name or an announcement whose registration ran into the time limit stayed unpublished until the container's next start or address change, or a restart of avahi. It is now tried again every half minute, until it holds or is withdrawn.
- **A USB device the guest gives up late leaves the list** — a guest can release a device some time after its detach was accepted, and an open page went on showing it until a reload. The list is now read again when the guest has let it go.
- **A card's lock says why on a tap** — the lock by the title of a VM's or a container's card gave its reason on hover alone, which a touch device never shows. A tap, a click or the keyboard now opens it, as the help icon's text.
- **Work that makes no progress is stopped at its limit** — an upload, a copy, a backup or an unpacking that stalled was looked at every 15 s or so, and could run that much past its limit: 75 s for one of 60 s. It now ends when the limit has passed.
- **No rate is an average of the time nobody watched** — the first figures of the host, a VM or a container after a pause gave the CPU, disk and network rates since the last time a page was open, an hour's average for one of an hour. The first figures after a pause of more than 90 s carry none now, and the page shows a dash until the next. The host's first figures after Wisp's start have none either, where they said 0: `usagePercent`, `perCore` and the disk and network rates of `GET /api/host/stats` and the `stats` topic can be `null`.
- **`WISP_CONFIG_PATH` moves the backup attempts' file too** — in development and tests `backup-status.json` was written into the checkout's own `config/`, where every other file Wisp writes there is beside the config file. An installed Wisp keeps it where it was.

## 2026-12-25

### New Features
- **An image's versions are one row** — the image library groups the images of one repository under a row that opens to its versions, the newest first, in the pickers too.
- **An image in use says by what** — each image names the containers and runners that use it, and a closed row how many of its versions are in use; `GET /api/containers/images` and MCP `list_images` carry it as `usedBy`.

### Bug Fixes
- **A container name containerd would refuse is refused at the name** — one ending in `.`, `_` or `-`, or with two of them together, was taken and then failed at the create's last step with an error that did not name the cause. Runners' names follow the same rule.
- **A container whose create or restore fails is not left in the list** — a failure at the last step removed its folder but kept it listed, and no image could be deleted, until another container changed.
- **A running VM's disk shows its size** — the size was read in a way QEMU refuses while it holds the image, so the disk list and the disk editor had none until the VM stopped.
- **A VM's disk resizes after an unclean host stop** — libvirt can leave a stopped VM's disk with QEMU's user, which Wisp could then not write. Disk images are now group-writable, by the group Wisp shares with QEMU, and an update gives a stopped VM's disk in Wisp's VM folder back to Wisp's user.
- **A resize says when Wisp cannot write the disk** — `DISK_NOT_WRITABLE`, where it answered that the disk was not found.

## 2026-12-23

### New Features
- **Help text opens on a tap** — the help icon by a card's title opens its text in a popover, on a phone too; hovering still shows it on a desktop.
- **A stored first boot password can be removed** — a Remove beside the password field takes the stored one away on save, which asks first; the guest locks the password at its next boot.
- **The app says when the host cannot run VMs** — on a host without `/dev/kvm`, New VM, Create and a VM's Start are off and say why; `GET /api/host` carries `canRunVms`.
- **New workloads attach to the bridge that holds the default route** — where it was the first bridge found, so another bridge on the host could win; `WISP_DEFAULT_BRIDGE` still overrides, now for containers and runners too.

### Bug Fixes
- **A run can write where it starts** — an image whose `WORKDIR` is inside one of the runner's folders (`WORKDIR /workspace/app`, a folder at `/workspace`) found that directory missing or not its own when the start did not send it, and two levels deep the run and its runner could not be removed. Wisp now makes it, as the run's user; a file or a link sent at that path fails the run (`RUNNER_INPUT_UNSAFE`).
- **A runner's folder inside another's path is refused** — `/workspace` with `/workspace/cache` answers an error that names both when the runner is made or changed: a run with such folders could leave a directory Wisp cannot remove.
- **A kept folder is made readable past an entry that cannot be** — at a run's end, one entry that could not be read or changed (a path deeper than the system takes) left the rest of that folder as the run wrote it, and a fetch of what the owner could not read failed.
- **A change made while a page connects is not missed** — a list that changed in the moment the events stream opened stayed as it was on that page until its next change.
- **A folder name a start cannot send is refused** — a runner's folder named `constructor`, `toString`, `valueOf` or one of four more like them could never be filled from an archive; such a name now answers an error when the runner is made or changed.
- **A folder the run's user cannot enter, on the way to where the run starts, says so** — a start that sent one (mode `0600`) ended the run with a server fault; the run now fails with `RUNNER_INPUT_UNSAFE`, naming the folder and its mode.
- **A workload's row opens by keyboard** — a VM's, a container's or a runner's row in the list is a link: it takes focus, opens with Enter, and opens in a new tab like any link.
- **An editor or a confirm opened before a job began goes off with it** — its Save or confirm button is off, saying which job, while the job holds the workload, where the server refused the request before.
- **On a phone the figures are spread across their two lines** — the address at the left, the name in the middle, the uptime at the right; a VM's three live figures from edge to edge, a container's two side by side about the middle.
- **A page's top and bottom gutter grows on a wide window** — it stayed 16 px at every width; a page's content sits 4 px lower from 1024 px up.
- **A page left by a full load no longer holds connections** — pages kept by the browser's back-forward cache kept their streams open, and after three of them a request on the next page waited over 15 s.
- **A link that leads out of the library is not offered** — the pickers listed a symbolic link to a file elsewhere on the host, and picking it was refused.
- **A VM restore as new shows its progress** — the tray shows a percent while the disks are copied back.
- **A backup that fails on a tool error is recorded as a failed backup** — `BACKUP_FAILED` with the tool's text, where it was `INTERNAL_ERROR`.
- **A VLAN bridge that netplan cannot apply leaves nothing behind** — its netplan file stayed and failed every later `netplan generate`, the boot's included, until the bridge was deleted.
- **A VM page opens while its guest hangs** — a read waits 2 s for the guest agent, where it waited up to 30 s; an answer that comes later still shows.
- **A guest's avahi keeps its name** — first boot setup sets `publish-aaaa-on-ipv4=no` in the guest's avahi config, so the guest does not rename itself `<name>-2`.
- **A workload's first figures are not zeros** — a VM's or a container's CPU, disk and network rates show a dash until there are two samples to measure between.
- **A one-off host stats read is a real figure** — `GET /api/host/stats`, `wisp host stats` and MCP's `get_host_stats` measure over about 250 ms of their own, where they averaged since whoever read last and read 0 after a start.
- **An unchanged app save asks for no restart** — re-saving a Zot or Jellyfin config that changed nothing no longer shows "restart required".
- **Devices of an app that sets them are set in one place** — on Jellyfin the shared devices are the app config's alone; a change from the Advanced card, lost at the app's next save before, is refused and the row is hidden.
- **An unreadable run log has one error** — `LOG_READ_FAILED` from the logs stream and the download, where they answered `CONTAINERD_ERROR` and `INTERNAL_ERROR`.
- **The OS update list has no download size** — the figure was always 0; `downloadBytes` is gone from `GET /api/host/updates/packages`.
- **A drive Wisp cannot adopt says why** — a detected filesystem such as `iso9660` names the reason on its Adopt button, and its UUID shows whole.
- **An update that does not come back says so** — the update page starts waiting for the new version when the install hands over, so its "may be slow" and "stuck" notes show when the backend never returns.
- **A rolled-back update's files go at the next download** — every staged tree is removed before a new one is made, where a failed release kept a few hundred MB for good.
- **The installer shows its last lines** — the follower reads the log to its end and then removes it; the "Access:" line was lost once in five pushes.
- **noVNC ships once** — a release held it under `frontend/public` and `frontend/dist`; the built copy is the one served.
- **A VM started outside Wisp with no saved definition is not shown** — a transient domain (`virsh create`) is not listed and answers as not found, where it listed and every change to it failed; its name stays taken. `VM_TRANSIENT` is gone.
- **An installed app's top bar is not blurred on an iPhone** — iOS 26 and later dim and blur the top of a home-screen web app unless a fixed bar sits at its top edge, which the top bar now is.
- **A stop sends SIGTERM once** — a stop asked in the moment a run's launch finished sent it twice and started the grace period again.

## 2026-12-22

### New Features
- **A run's files go in by folder and by file** — a start sends one `.tar.gz` for each folder it fills, holding that folder's content, and single files at a path in a folder, unpacked in the order sent, so a stored archive and a file made for the run go together. In the CLI, `--folder <name>=<folder, .tar.gz or ->` and `--file <folder>/<path>=<file or ->`; in the Run dialog, an archive and files for each folder.
- **A run's output comes back by folder or by file** — `GET …/output/<folder>` answers one kept folder as the archive a start takes, `GET …/output/<folder>/<path>` one file as it is; `wisp runners output <name> <run> <folder>[/<path>]` saves either. A run's page has a Download for each kept folder and says when it was last fetched. Any number of fetches of one run go on together: what the run left unreadable is made readable to its owner once, when the run ends (`000` becomes `400`, a folder `500`).
- **The one archive for a whole input or output is gone** — with it the CLI's `--input`, the API's `GET …/output`, and Download on a run's row. A run with an input that v3.1.0-beta.1 recorded shows an error on its page; it leaves as newer runs replace it, or at once with `sudo rm -r /var/lib/wisp/runners/<runner>/runs/<run>`.

### Bug Fixes
- **A run that left many read-only folders is removed** — past 64 of them (a Go module cache), or with a folder of its own left at mode 000, the run stayed on disk when newer ones replaced it or its runner was deleted.

## 2026-12-21

### New Features
- **Runners: an image run on demand, to its end** — a runner holds an image and its settings; each run gets its own name, LAN address and `.local` name, its log, and a record of how it ended and what it used. A start sends folders in, the kept folders come back as one archive, and the newest runs are kept. `wisp runners` creates, runs (`--follow` to its end), stops, updates and changes them; MCP starts, reads and stops runs; the overview lists the runs that are on.
- **Runners in the browser** — runners are a third kind in the workload list, with a New Runner form and a page to set their image, variables, folders, limits, network and command; Run starts a run with a label, an input archive and variables, and a run's page follows it live (address, CPU, memory, log) until it ends, then shows its outcome, usage and output to download. The top bar's Running count adds the runs that are on.
- **A run uses no swap** — with a memory limit or without one: past its limit a run's process is killed for memory, and the run's record counts it in `usage.oomKills`.
- **A container uses no swap** — with a memory limit or without one, from its next start: a container past its limit is now killed for memory where it swapped before.

### Bug Fixes
- **A log tail gives the lines asked for** — a container's last log lines over MCP came one short.

## 2026-12-20 (v3.0.1)

### Bug Fixes
- **The figures card reads one line a figure** — the address, the name and the uptime sat on a second line under their labels; a name too long for its line is cut, its whole text on hover.

## 2026-12-20 (v3.0.0)

### New Features
- **A host on v2.8.0-beta.1 or older does not update to this release by itself: update it once by hand.** On the host, as the user Wisp runs as, with the release's tarball: `tar -xzf wisp-X.Y.Z.tar.gz`, `cd wisp`, `./scripts/install.sh /opt/wisp` (it asks for sudo's password, and, on a host with no bridge on its uplink, to create one). Settings, password, port, VMs and containers stay; a running container keeps running. A host whose network cloud-init manages is refused until its network is switched off with the one line the message gives. From then on updates run by themselves again.
- **A workload's figures stay on screen** — on a window 1280 px and up, a VM's and a container's page shows them as a card at the right of the groups, with a copy button for the address and, under it, links to the page's groups.
- **An agent token starts and stops a VM** — start, stop, restart and force stop, over the API, MCP (`start_vm`, `stop_vm`, `force_stop_vm`, `restart_vm`) and the CLI (`wisp vms start | stop [--force] | restart`); creating, editing and deleting a VM stay admin.
- **A VM's stop ends when the VM is off** — it runs as a job on the page, the API, MCP and the CLI; a guest that ignores the request fails it after 5 min (`VM_STOP_TIMEOUT`), and Force stop stays available meanwhile.
- **Containers from the `wisp` CLI** — `wisp containers create` makes a container with its env, secret env, command, limits and mounts and starts it, as one job; `start`, `stop` and `restart` wait for their job, and `--no-wait` hands back the job's id for `wisp jobs wait`.
- **Change a container from the CLI** — `wisp containers set` changes any of its settings, adds env and mounts, and saves an app's config (a Caddy's sites); `wisp containers update` pulls its image again, or moves it to another, and restarts it.
- **Files and images from the CLI** — `wisp containers upload` sends a file to a file mount, or a zip or a whole folder (zipped as it is sent) to a folder mount; `wisp images push` uploads a `docker save` archive, from a file or a pipe, and prints the `localhost/` name to run it by.
- **Deploy and image update over REST** — `POST /api/containers/deploy` (create, settings, mounts and start as one job) and `POST /api/containers/:name/image-update`, the jobs MCP's `deploy_container` and `update_container_image` start; `deploy_container` takes a command and `start: false`.
- **MCP's instructions say what the CLI adds** — settings, mounts, uploads and images, beyond the tools.
- **The whole host from the CLI** — `wisp overview` maps the host, every container and every VM with its state and address; `wisp vms list` and `show` read the VMs, a running one with its guest's name and address; `wisp host stats` and `hardware` print the host's live figures and its hardware.
- **Mount sizes and the image check from the CLI** — `wisp containers usage` prints the size on disk of each mount, and `wisp images check` runs the image update check and waits for it.
- **The overview and the host's figures over REST** — `GET /api/overview` and `GET /api/host/stats` answer what MCP's `get_deployment_overview` and `get_host_stats` return; `GET /api/vms/:name` carries when the VM started and its guest's name and address, as `get_vm` does.
- **An agent token scope** — a third API token scope between read-only and admin: it builds, runs and updates containers (create, lifecycle, settings and env, folders and files kept on the host, services, a backup, the image check) and cannot delete, give a container more reach into the host, or change a VM or the host. Over MCP it calls every tool. The token form preselects it; existing tokens keep their scope.
- **The token form is a dialog** — a label and the three scopes, each with what it allows.
- **Upload an image archive** — the tar `docker save` writes, from the image library's OCI view or with an agent token (`POST /api/containers/images/upload`): each image runs with no registry, under its name with `localhost/` as its registry host.
- **A `localhost/` image is never pulled** — the update check skips it, a create or a start uses the image the host holds, and a new upload under the same name flags the containers on it for a restart.
- **The `wisp` CLI** — one binary, served by Wisp in its own version for macOS, Linux and Windows and installed with one line from Host → App Config → API tokens; it signs in with an API token, as profiles or from `WISP_URL` and `WISP_TOKEN`, and lists and shows containers, their logs, images and jobs, as text or as the API's JSON.
- **One version on both sides** — Wisp refuses a CLI of another version, which says so, and `wisp update` replaces it with the Wisp's own.
- **MCP's instructions name the CLI** — with the line that installs it from this Wisp.
- **Wisp gets the host's certificate itself** — a domain and a Cloudflare API token in Host → App Config → Certificate give the host a Let's Encrypt certificate for the domain and every name directly under it, by the DNS challenge; Wisp renews it, and the Host row and the App Config tab show a dot while an attempt failed.
- **The Caddy app serves its sites with it, on the stock `caddy` image** — its config is the sites alone, under the certificate's domain; a new certificate reaches a running Caddy without a restart.
- **Existing Caddy containers move to Wisp's certificate** — the update takes the domain and the token of the first Caddy container (by name) into the certificate setting; each Caddy container keeps serving with its own certificate until Wisp's first delivery, then needs one restart, and can be moved to the stock image with **Use the app's image** in its Image group.
- **The certificate renews itself** — a check at every start and once an hour renews it past two thirds of its lifetime, tries a failed attempt again an hour later, and gives an app container whose files are not the current certificate (a busy one, one restored from a backup) the one Wisp holds.
- **Use the app's image** — an app container whose image is not its app's own gets it back in one click.
- **Wisp runs on Node.js 26** — setup installs it, on a new host and at a host's next update.
- **Sizes read the same everywhere** — B, KB, MB, GB and TB in powers of 1024, one decimal under 100 and none from 100 up: Host storage showed KiB and GiB, the OS update's download size counted in powers of 1000, and the memory card said 15 GB where the top bar said 14.9. A drive whose size cannot be read shows a dash, not 0 B.
- **Memory reads the same on every page** — a container's memory and limit, and a memory folder's size, read like a VM's ("128 MB / 512 MB", "2 GB"), and their fields say MB.
- **Buttons are one set of looks** — every button, tab, menu item and choice comes from a few shared pieces, so the same action looks the same on every page; a keyboard focus shows the accent ring, a disabled button keeps its reason on hover, and a control that only navigates is a link (middle-click opens it in a tab).
- **The update cards show a date** once the last check or the release is more than 30 days old.
- **Every page's cards share one set of gutters** — on the Host tabs cards sit closer together, and on a phone the Host tabs and the create pages have the workload pages' narrower side margins.
- **More actions are icons** — a detected drive's Adopt, Home's Add link and Add group, and a finished job's Dismiss; each names itself on hover.
- **A release holds only what a host runs** — the install and update tarball no longer carries the project's docs, its development scripts and checks, or its test fixtures; an update removes them from the host. The README's screenshots come with it.
- **A workload's figures are one row** — the address, the name and "up" with the uptime as one quiet line, then the live figures with their labels: CPU and memory for a container ("7 / 256 MB", the unit once when both amounts share it), CPU and the disk and network rates for a VM; on a phone a VM's disk and network read one number each, both directions summed. A value Wisp does not have yet is left out. Only the line of address and name is ever cut, the name first, with the whole text on hover; a changing figure moves nothing. Paused, the row says "Paused", for a VM and a container alike.
- **Pages show the state; edits happen in small forms** — every page shows its settings as text, in groups. A group's Edit opens a form that holds the values as they were when it opened and saves only what changed; a switch or a button on a page acts at once. No page has a Save of its own, and the last save wins. On a phone every form and dialog is a sheet from the bottom.
- **The VM page in groups** — Size, Disks and media, Network, First boot setup, USB devices, Start-up and System. Its figures sit at the top instead of a bar at the bottom; Pause or Resume, Force stop, Rename, Change icon, Back up now and Delete are in a More menu. A saved change that waits reads "Stop and start to apply", also when QEMU was updated since the VM started.
- **A VM's technical settings are in Expert settings**, from the System group, and all of them need the VM shut off: boot order and menu, video, console protocol, guest agent, memory balloon and the random number device could be changed on a running VM before.
- **The container page in groups** — an app's own groups first, then Image, Environment, Storage, Network, Limits and restarts, Start-up and backups, Advanced. Its figures sit at the top; Kill, Rename, Change icon, Back up now, Eject and Delete are in a More menu. An app's rows (a Caddy site, a Zot or Samba user, a Samba share, a Jellyfin library) are saved one at a time. A service is announced from a form that offers the image's exposed ports.
- **New VM is a short form** — a name, what it runs (Linux image, Linux installer, Windows 11, Other), the image, a size and a disk, and for a Linux image the user, a password and SSH keys. The server sets the rest from the VM's profile; a Windows 11 VM gets the library's VirtIO driver ISO as its second CD. A VM remembers its profile and its page shows it, instead of guessing Windows from the name; existing VMs get one at the update.
- **New container is a short form** — a name, and an image or an app.
- **Wisp keeps a list of SSH keys** (Host, App Config) — add one by pasting it, import a GitHub user's keys, rename one, mark the defaults for new VMs, remove one. New VM and first boot setup pick from the list, several keys if wanted; a key pasted there is added to it. A VM keeps its own copy of its keys, so removing one from the list changes no VM.
- **First boot setup** — no on/off switch: Save turns it on and rebuilds its disk ("Regenerate ISO" is gone), Remove takes it away after asking. It can be edited on a phone. An empty host name means the VM's name, and a VM whose name is no host name gets one made from it. A VM made from a Linux image starts with package update off.
- **The settings pages in groups** — This server, Storage paths, Password, SSH keys, Single sign-on and API tokens on App Config; Backup and Scheduled backups on Host Mgmt. LAN discovery, single sign-on and scheduled backups are switches; the SSO switch waits for the issuer, client ID and secret. A backup's second destination can be any mount, a drive as well as a share. A retention out of range is refused instead of quietly changed.
- **What needs a workload stopped is editable only when it is stopped** — a VM's name, size, disks, adapters and Expert settings only when it is shut off (so not while it is paused or crashed either); a container's name and network only when it is stopped. CD-ROM and USB changes still work on a running VM.
- **Removing stored data asks first** — a mount or a Samba share kept on the host (also when the share moves to a storage mount), and a VM's first boot setup, each naming what goes.
- **A command is busy until the server answers** — until its ack, or for one that runs as a job until the job ends. It no longer waits for the screen to show the change, which follows a moment later.
- **A backup made before VM profiles can't be restored**: the restore says so and asks for a new backup of the VM.
- **One install and update path that ends usable** — install and every update run the same re-runnable setup, which ends with VM and container networking working. Setup makes the bridge `br0` on the host's uplink through netplan, keeps the host's address and DHCP lease, checks the result, and puts the original back when the check fails or the step is stopped. The original netplan file is kept under `/var/lib/wisp/network-before-bridge`, and `docs/specs/DEPLOYMENT.md` gives a four-command recovery for the console.
- **Supported hosts are netplan hosts** — Debian or Ubuntu with systemd 254 or newer (Debian 13, Ubuntu 24.04 and later), the network run by netplan with the networkd renderer, a plain Ethernet uplink on DHCP or a static address. Any other host is refused before anything changes, with a code and a remedy listed in `docs/specs/DEPLOYMENT.md`. **These hosts can't take this release:** Arch; systemd older than 254 (Debian 12, Ubuntu 22.04); and a host whose network NetworkManager, plain systemd-networkd or ifupdown runs, including one an earlier release bridged with `nmcli` or networkd files. The install refuses them before anything changes, and the host stays on its release until netplan runs its network.
- **A host without KVM installs** — it runs containers, and setup's last lines say how to turn virtualization on.
- **State migrations run at every start** — the backend runs the pending ones before it serves a request; a failed one stops the start, and an update then rolls back.
- **Updates** — a backend that does not stop fails the update before anything is changed, and a failed restore ends the rollback with instructions instead of starting a mixed tree. An install without a terminal needs passwordless sudo and says so first.
- **The job tray follows every job** — a scheduled backup, an hourly check, an MCP job or one started in another tab shows in the tray and marks its workload busy with no reload. A VM and a container of the same name no longer mark each other busy.
- **Renaming or deleting a VM** moves or removes its sidebar section and backup status, as for a container. A rename sent together with a change that fails still renames, with its follow-ups done.
- **One lock rule for VMs and containers** — every command that changes a workload takes its lock, so more commands answer 409 `VM_BUSY` / `CONTAINER_BUSY` while a job holds it: a VM's stop, force-stop, reboot, suspend and resume, create and restore as new (they hold the new name), and a container's mount file and zip upload, content write and init. A kill during a container stop cuts the stop's grace period short.
- **VMs are no longer published by Wisp** — a guest announces its own `.local` name: cloud-init installs `avahi-daemon` by default, and Windows and macOS guests announce theirs. The VM's Local DNS setting is gone, and `localDns` leaves the VM API (a request that sends it answers 400) and MCP's answers, with a VM's `mdnsName` in the deployment overview and `mdnsHostname` in the VM stats stream.
- **API: every error is `{ error, detail }`** — `error` is a stable code (it was the message) and `detail` the message, on HTTP, on a job's last event (`{ step: "error", error, detail }`), on stream error frames and in MCP tool errors. Every answer has a code, the framework's included; `docs/specs/ERROR-HANDLING.md` lists each with its status. Paths are redacted only in a tool's own text. Statuses that changed: a request that fails its shape is 400 `VALIDATION_FAILED` (hand-written checks answered 422 `INVALID_VM_NAME`, `INVALID_CONTAINER_NAME`, `BACKUP_INVALID`, `INVALID_USB_ID`); an upload over its limit is 413; a non-multipart body to an upload route is 415; `SMB_INVALID` is 422 and a mount that fails 503; a host read with libvirt down is 503; a wrong password is 401 `LOGIN_FAILED`; a GitHub keys failure other than "not found" is 502.
- **API: one job list and one progress stream** — `GET /api/jobs` replaces `/api/background-jobs` (rows `{ jobId, kind, title, subject, status, createdAt }`, also the `jobs` topic on `/api/events`), and `GET /api/jobs/:jobId/progress` replaces the six per-feature progress routes. A job starts with `{ jobId, kind, title, subject }` and ends with `{ step: "done", result }`, the error event, or `{ step: "cancelled" }`. Kind `backup` is now `vm-backup`. `GET /api/host/updates/packages` only reads (`{ packages, downloadBytes, checkedAt }`, no `?refresh`); `POST /api/host/updates/check` starts the check. The image check's `skipped` event carries `error` and `detail`. A job started during shutdown answers 503 `SHUTTING_DOWN`.
- **API: unknown keys are refused** — every route declares its schemas; an unknown key in a body or a querystring answers 400 naming it (it was dropped), a JSON body is not coerced, and values that were clamped or guessed are refused (`intervalMs`, `cols`/`rows`, `deleteFiles`, `force`, an empty name filter, a malformed run id). Bodies that changed: `GET /api/vms` gains `startedAt`, `guestAgent` and `staleBinary`, and `GET /api/vms/:name` loses `_hostdevs`; a container's unset `network.interface` is `null`; `check-url`'s failure is `{ ok: false, error, detail }`; a backup attempt's `error` is a code with the message in `detail`; container eject is `POST /api/containers/:name/eject`, and a `PATCH` with `eject`, or with `appConfig` and other keys, answers 400. A console's bad name is an HTTP 400 before the upgrade (close code 4000 is gone).
- **API: `POST /api/vms` takes a required `profile`** (`linux`, `windows-11`, `other`) in place of `template` and `osVariant`; a VM's list row, its detail and MCP's deployment overview carry `profile` in place of `osCategory`.
- **API: a first boot setup only for a Linux VM**: `POST /api/vms` with `cloudInit` and `PUT /api/vms/:name/cloudinit` answer `INVALID_REQUEST` for a Windows 11, Other or profile-less VM.
- **API: `GET /api/settings` carries `sshKeys`** (each with its name, key, default, type and fingerprint), written by `POST /api/settings/ssh-keys`, `POST /api/settings/ssh-keys/github`, `PATCH` and `DELETE /api/settings/ssh-keys/:id`. `GET /api/github/keys/:username` is gone, and a first boot setup no longer takes `sshKeySource` (migration `0013` removes it from stored setups).
- **MCP** — tool arguments are checked against each tool's schema (`VALIDATION_FAILED`; `lines` is refused, not clamped); `get_job` reads every job and returns `{ jobId, kind, title, subject, status, createdAt }` with `progress`, `result`, or `error` and `detail` (`startedAt` is gone); `check_image_updates` returns `{ checked, updated, flaggedContainers, lastCheckedAt }`; a scope refusal is `SCOPE_INSUFFICIENT`.
- **Login and outbound requests** — a refused SSO login redirects to the login page; the discovery document must name the configured issuer, an `https` issuer's endpoints must be `https`, and an ID token needs `exp`. Requests for a URL typed by the user refuse more forms of private address and bound the answer's size. `WISP_CONFIG_PATH` is for development and tests: an installed Wisp started with it set refuses to start.
- **A VM's firmware, machine type and a disk's bus are set when it is made, and shown afterwards** — Expert settings and the disk editor show them as text. API: `PATCH /api/vms/:name` with `firmware` or `machineType` answers 400, and `POST /api/vms/:name/disks/:slot/bus` is gone (it failed for any bus but VirtIO).
- **A backup in an older layout can't be restored** — one with uncompressed disks, or whose manifest does not name the VM's directory, is refused with `BACKUP_INVALID` and asks for a new backup.
- **API: the container stats stream loses `netRxBytes` and `netTxBytes`**, which were always 0.
- **A privileged helper is only ever the one setup installs** in `/usr/local/bin`: the `WISP_POWER_SCRIPT`, `WISP_DMIDECODE_SCRIPT`, `WISP_SMARTCTL_SCRIPT`, `WISP_NETNS_SCRIPT` and `WISP_CNI_SCRIPT` overrides are retired (the update removes their lines from `runtime.env`). A missing helper, a refused sudo and a helper's own failure are told apart in the answer.
- **The privileged helpers check every argument before they run anything** and bound what they run, so a hung mount or disk read ends at its limit with no root process left behind.
- **`wisp-cni` writes the container network itself**: setup removes `/etc/cni/net.d/10-wisp-bridge.conflist`, and `WISP_CNI_BIN_DIR` and `WISP_CNI_CONF_DIR` are retired (the update removes their lines from `runtime.env`).
- **Removable disks and SMB shares are mounted `nosuid,nodev`**: a setuid program or a device file on them is not honoured.
- **An SMB share with no username and no password mounts as a guest**, and one with a username and no password mounts too.
- **API: a container's `network.interface` must be a network interface name** — a `PATCH` with another answers 400 `VALIDATION_FAILED`.
- **Setup installs exactly this release's helpers and their sudo rules**: any other `wisp-*` in `/usr/local/bin` or `/etc/sudoers.d`, an earlier release's, is removed.
- **`wispctl` keeps `password` and `svc start|stop|restart|logs`**: `wispctl local …` and `wispctl svc uninstall` are gone.
- **An update is the new release's own install, with a way back**: the updater stops Wisp, keeps a copy of the install folder, and runs the new tree's install (copy, setup, start); when any of it fails it puts the copy back and runs the old release's install, which also removes what the new one added.
- **An install and an update keep the same files**: `config/` holds the host's own files, which neither deletes or overwrites; everything else in the install folder is the release's, and what it no longer ships is removed.
- **Every open tab stays current** — a change made in one tab shows in every other tab with no reload. This covers settings, sections and the home page, VM and container edits, host mounts, network bridges, the image library, images, API tokens and the Wisp update check.
- **A renamed container is followed everywhere** — containers get a permanent id (migration 0008), so a tab open on a container renamed in another tab moves to the new name.
- **API: commands answer with an ack** — a route that changes state answers 204, `201 { id }` or `202 { jobId, title }`, and the new state arrives on the `/api/events` stream's new `changes` topic. **Updating:** an API client that read the new state from a command's response must now `GET` it.

### Bug Fixes
- **"A model like the host's" CPU can be chosen** — creating or saving a VM with it always failed with a libvirt error.
- **A VM created with BIOS firmware boots** — it had no ACPI, so a current Linux image never reached its network and a stop request was not heard.
- **The Home Assistant OS download finds its image again** — it takes the newest release that carries the image, where upstream's latest was published without it.
- **A backup's age is right in every time zone** — a backup made just now read "2h ago" in UTC+2.
- **Deleting a workload's last backup removes its folder** — the empty folder stayed at the destination.
- **The New VM form says when the library did not load** — its Image field kept reading "Loading the library…" under the error.
- **Stop is refused on a VM that is not running** — a paused one included, where the request went to a guest that could not act on it.
- **A page's state follows the VM or container at once** — the header waited for the next stats tick, up to 5 s, and now shows "Shutting Down" too.
- **An upload reaches a running container** — a zip upload empties the mount's folder and fills it, and a file upload is written into the mount's own file, as the editor's save is; the container read the old content until a restart.
- **A deploy refuses an env name given twice** — in `env` and in `secretEnv`, where it silently became a secret; an empty name is refused too.
- **The overview gives a container's address without its mask** — `10.0.0.5`, where MCP's overview sent `10.0.0.5/24`.
- **A guest that does not answer is asked once in 30 s** — a VM whose guest agent hung until its bound was asked again by every read.
- **A zip upload's staging file is removed at the next start** — a crash during the upload or the extract left a file as large as the zip in the container's folder.
- **An app container that needs a restart is not reloaded** — a save that changes its env, its mounts or its devices, or one on a container already flagged restart required, is stored for the restart instead of failing its reload and rolling back.
- **The SSRF guard follows no redirect from https to http**, and none for a request that carries a credential or a body.
- **The New VM and New container forms are as wide as a workload's page** — both were narrower, each by a different amount.
- **A container that is not running reports no figures, not zeros** — its stats stream answers `null` for CPU, memory and uptime in any state but running, as a stopped VM's does; its detail, which MCP's `get_container` reads, answers `null` for the uptime and, without a task, the pid.
- **A figure Wisp does not have shows a dash, not "0.0"** — a rate, a percent or a temperature in the top bar and the Host overview; on a workload's page a CPU figure the stream lacks is left out, like its memory.
- **A failure Wisp used to drop silently is logged** — a cleanup that left a folder behind, an unreadable backup folder, a rollback step that failed, a config the mDNS publisher could not read; the journal now says so.
- **One path holds one host mount** — adding a mount, or moving one, onto another mount's path is refused (409 `MOUNT_DUPLICATE`), and a settings file that holds two mounts on one path stops Wisp's start, naming both.
- **The password, a backup's manifest and a container run's record are written atomically** — a crash mid-write no longer leaves a truncated file.
- **A network link whose speed is unknown shows a dash** on the Host overview, not "-1 Mbps".
- **A paused container's page no longer shows zero figures**, and a VM's page no longer reads "State: running" while its first figures load.
- **`config/runtime.env.example` names every setting an operator may set** — the containerd socket, the extra WebSocket origins and the update repository were missing.
- **A failed RAM read says so on Host Overview** (`memory: null` with `memoryError` in the hardware inventory), where it showed no modules.
- **A sudo refusal on Ubuntu 26.04 (sudo-rs) reads as a refusal** naming setup, not as the helper's failure.
- **A sections or homepage save no longer fails** because of a failure that follows the save.
- **A running container's IPv4 address is followed again** — a DHCP renewal that hands it another address reaches its record and its `.local` name within a minute; the probe never read it before.
- **"Restart to apply" only after a change that needs it** — re-sending a container's current command, limits, root setting or network no longer sets it.
- **A container whose network files are missing fails its start and names the file** — the netns or CNI helper or the containers' resolver file — instead of starting with a built-in network or without `.local` names; running setup again puts them back.
- **A console password set outside Wisp survives an edit**, and a VM started with `virsh create` is no longer made permanent by one: Wisp refuses to change its definition (409 `VM_TRANSIENT`).
- **An edit made as a VM starts is no longer lost**: every change to a VM's definition is written one at a time.
- **A CD change on a paused VM applies at once**, as on a running one; a VM that is on but not running (paused, crashed) counts in the top bar, an edit to it sets "Stop and start to apply", and the server refuses its rename too.
- **A VM made with the memory balloon off has none**; libvirt added one before.
- **First boot setup turned on for a running VM adds its CD** at the next start, and the VM shows "Stop and start to apply"; it said saved and never added it. A seed CD that can't be attached fails the save.
- **A VM or container that is gone says so** — deleted elsewhere or never there, its page shows "No VM named …" with a way back, instead of spinning or closing.
- **After a rename saved from its page, the page goes to the new name** on the tab it then shows, only while it still shows the workload. A rename made in another tab is followed too: the page, finding the old name gone, goes to the name the list gives the workload's uuid.
- **The open VM page no longer closes on an empty VM list**, which is what an unreachable libvirt answers; the container page already stayed open.
- **A failing or refused live feed shows, instead of going quiet** — the sidebar's sections, the job tray and the backups panel say when their feed fails, keeping what they showed. A refused events stream empties the workload list, the sections, the home page and the tray and shows the refusal in each, and the top bar says "Live updates stopped" with the reason and a Retry; the list's Retry reconnects the stream.
- **A page behind a proxy is not logged out by the proxy's own 401** — a lost session is recognised by Wisp's code, and a stream Wisp refuses ends with its error ("Live updates stopped" in the top bar) instead of retrying for ever.
- **A failed refresh keeps what was shown** — every view shows its read's error over the data it already had (dismissible), or as its error state with a Retry; a record shown in several places is read once.
- **Section, modal and feed errors use one banner, which can be dismissed** over data already shown; a feed with nothing shown offers a Retry. A dropped device, USB or log stream shows as a status line while it reconnects, not as an error.
- **Every inline error stays until it is dismissed or its command runs again**; a re-read of other data or opening an editor no longer clears it. Commands on different rows run side by side, each failure in its own banner.
- **A workload's error bar clears when its next action begins**; an action that fails again shows its new error.
- **A form says what keeps its Save off** — a missing or invalid value shows under its field, with the reason on Save: a VM's CPU or memory the server would refuse, a container command that does not parse, a limit that is not a whole positive number, an SSO issuer that is not a URL (several of these were sent and refused, or saved as 0).
- **A form cannot be closed while it saves**, so a failed save always shows its error.
- **A confirm closes when accepted and the row or button shows the command running** — a backup's delete and in-place restore, the host's power off and restart, and an API token's revoke used to wait in the dialog. A library file's rename and delete, and an image's delete, show on their row.
- **Every control of a row is disabled while a command on that row runs** — an SMB share's mount, test, edit and remove, a drive's, a container mount's edit while it uploads, an environment variable's edit while it is removed, an image's check and delete, a backup's restores and delete (an in-place restore shows busy from the confirm on). Removing a NIC disables every NIC's edit and remove until it lands: each re-sends the whole list.
- **A job cut short (cancelled) is a failure for every command that runs as one**, shown with its message, not as done.
- **The container backup dialog shows the backup's progress** like the VM's, instead of closing once it started; it follows a backup already running when it opens.
- **The image update check's flagged containers show as that check's result** ("Your check flagged …") beside the status line, which shows the stored status only; a check running when the page opens is followed to its end. A check that ended while the page was away shows only in the stored status, without how many containers it flagged.
- **Backup destination pickers wait for the settings** — they show a loading line, or the settings' error with a Retry, instead of offering Local alone; an unlabelled backup mount is called Network everywhere.
- **The backup schedule saves Local first, then the network mount**: a backup writes them in that order, so a failing mount never skips Local.
- **The Software page shows a failed settings read**, with a Retry before they loaded; the update card shows only its own status read's failure.
- **Clearing the server name in App Config restores the default name**, instead of being ignored.
- **A Cloudflare token or a Zot OIDC client secret typed and cleared again keeps the stored one**, instead of saving it empty.
- **Bridge pickers show a bridge made or removed elsewhere** without a reload.
- **The VLAN bridge dialog takes the first parent bridge** even when it is opened before the bridges have loaded (Create stayed disabled).
- **A network bridge's delete error shows in the Network Bridges section**, not above the page.
- **A failed SMB connection test shows as a dismissible error** in the share dialog.
- **A NIC's MAC is saved trimmed and in lower case.**
- **Creating a VM, adding a disk image or inserting an ISO from the library works on a host whose image library is not `/var/lib/wisp/images`**: the page sends the file's name, and the server finds it in the library.
- **A container mount named with `%`** can be edited and removed (it answered 500, or acted on another mount).
- **An unreachable containerd is an error** — a create, rename or restore no longer reads it as "name is free" or "image not local".
- **A failed Eject shows its error**, and the image-update job shows in the tray.
- **A VM with a long name can be assigned to a section** (names up to 128 characters).
- **An install that does not finish can be dismissed**, which stops waiting for the backend.
- **A Retry shows its read on its way** ("Retrying…").
- **With libvirt or containerd down, the sidebar and the pages say so** — the VM or container list shows its error with a Retry (one line per list) over the list last read, instead of "no workloads" or a guessed state; a VM's or container's page shows its read's error; the Home page and the bridge, image, library-file and mount deletes fail the same way. The top bar shows "—" for the figures that come from the lists.
- **A stopped or restarted libvirt is noticed** — while a page is open, the VM list shows libvirt gone and back by itself within seconds, and VM events resume after a libvirt restart.
- **A delete is refused when Wisp cannot tell whether the thing is in use** — a library file, an OCI image, a host mount or a bridge, with the read that failed as the reason.
- **A name check that fails is not "the name is free"** — creating, restoring or renaming a VM while libvirt cannot answer is refused.
- **A delete says what it could not remove** — a VM whose folder stays ends as failed, naming the folder; a VM that cannot be stopped is not deleted (its disks could be removed under the running VM). A container delete stops at the step that failed, naming it, and can be run again; a network lease it could not release does not stop it, and the delete ends saying so.
- **Live figures that could not be read are not shown as zeros** — a VM's or container's figures show the read's error instead.
- **containerd started after Wisp is picked up** without restarting Wisp.
- **A network share that does not answer no longer freezes Wisp** — the Host page's filesystem usage lists local storage only, so it never reads a share (a share's state stays on the Mounts card); a running container's own mounts are no longer listed there either.
- **Container `.local` names come back after the system bus restarts** — Wisp reopens its mDNS connection by itself and publishes the names again, without a restart.
- **Failed host reads are logged** — a SMART, RAM, sensor, USB or other host read that fails is in the journal instead of silently left out.
- **Buttons stay busy until the change is in** — a control that sent a command stays busy until the new state reaches the page, or for at most 30 seconds.
- **Load errors stay visible** — a failed reload shows its error until dismissed, and an older reload that answers late can no longer overwrite a newer one.
- **Container names are checked** — an empty or space-padded name is refused (422), and a save that changes nothing is not sent.
- **A container keeps its id when restored in place**.
- **Cloud-init is saved safely** — `cloud-init.json` is written atomically and before the cloud-init disk is detached.
- **The backend stops cleanly** — shutdown finishes within 10 seconds, and an unhandled error is logged and ends the process so systemd restarts it.

## 2026-11-14 (v2.7.0)

### New Features
- **Long actions keep going when you leave the page** — starting, force-stopping, deleting and restoring a VM; starting, stopping, restarting, deleting and restoring a container; removing a container mount or its data, deleting an image and unpacking an uploaded zip; checking for and installing OS updates, adding and removing a network bridge, unmounting and removing storage, and updating Wisp run in the background: the jobs tray shows their progress, and closing the page no longer stops them. A request that can't go ahead (a name taken, a VM already running, a bridge in use) is still refused at once.
- **Agents follow their long actions** — the MCP tools that deploy, update, start, stop or restart a container, or check for image updates, return a job id, and the new `get_job` tool reads the job until it finishes.

### Bug Fixes
- **A cloud-init that fails to load can no longer be overwritten by mistake** — the section says it couldn't load and offers Retry instead of "Configure".
- **Pages say when something failed to load** — the workload list, home page, logs, USB devices, stats, hardware, storage, API tokens, backups, the image library and bridges show "Loading…" while they load and an error with Retry when they fail, instead of an empty page; settings forms wait for the real settings instead of showing defaults.
- **Dialogs behave** — Escape closes only the dialog on top, Tab stays inside it, the page behind can't be clicked, focus goes back where it was, and a click beside a dialog no longer closes it and loses your edits. The phone menu drawer and the small pop-up menus work the same way, and pop-up menus stay on screen.
- **Phones and tablets** — opening a dialog no longer pops up the keyboard, row buttons are visible on an iPad, and small buttons are easier to tap.
- **OS updates are no longer cut off after 10 minutes** — an update runs as long as the package manager keeps printing, and is stopped only after 15 minutes of silence.
- **Stalled work fails instead of hanging** — a VM backup or restore that copies nothing for 10 minutes, an image pull or zip unpack that makes no progress for 5 minutes, an upload that sends nothing for a minute, and a Wisp update whose download, unpack or package install stalls are stopped, saying what stalled. A stuck container backup or restore is now stopped completely.
- **Large mounts no longer hold up the usage view** — sizing a container's mounts stops after 20 seconds and shows what it has measured as partial.
- **A config typo stops the start instead of becoming a default** — an unknown key, a wrong type, an invalid value or invalid JSON in `wisp-config.json`, a bad `runtime.env` line or `WISP_*` value, an unreadable `wisp-password`, or a `WISP_DEFAULT_BRIDGE` naming no bridge fails startup with a message naming it; invalid `trustedProxies` entries are no longer skipped. **Updating:** a config that earlier releases tolerated now fails the update, which rolls back — unless it is something the update repairs itself (retired keys, mounts outside `/mnt/wisp/`, a deleted backup mount still referenced).
- **Cloud-init edits keep the password** — saving the Overview form with the password field blank keeps the password on file, as the field says, instead of removing it.
- **Disabling cloud-init no longer takes a new password** — a password typed while turning cloud-init off is ignored, and the summary shows a password only when one is really on file.
- **"Restart required" clears after a restart** — the flag is cleared when the VM or container starts, and a container's address update can no longer bring it back.
- **Viewing a VM or container writes nothing** — opening lists and detail pages no longer rewrites a container's config or a VM's definition.
- **Old container configs are migrated on update** — a flat env, a non-bridge network, a missing MAC or a leftover `vlan` field is brought to the current shape (migration 0007); a running container whose network changed shows "Restart required".
- **Container network must be bridge** — a config change to another network type is refused (422) instead of being accepted and silently reset to bridge at the next start.
- **Container create takes only its own fields** — extra fields sent to `POST /api/containers` (such as a flat `env`) are ignored instead of stored.
- **An interrupted container start is redone in full** — a task left created but not started is discarded and the container starts normally.
- **Old backups are marked manual** — VM and container backups from before backup origins existed record `manual` (migration 0007).
- **A stopped VM stops resolving as `<name>.local`** — a VM's mDNS register and deregister run one at a time, so a quick start/stop no longer leaves a stopped VM published.
- **Bad graphics or video types are refused** — `graphicsType` / `videoDriver` other than the values Wisp writes answer 400 instead of reaching the VM definition.
- **A VM without disks can get a primary disk** — **+ Add disk** offers `sda` when the VM has none.
- **Cloud-init for a missing VM answers 404** — and no longer leaves a stray VM directory behind.
- **VMs appear once libvirt is up** — a backend that started before libvirt-dbus retries the connection instead of showing no VMs until a restart.
- **The VM console reconnects after a network drop** — a session dropped mid-way retries while the VM is running.
- **Renaming a container releases its old DHCP lease** — the old name's network is torn down with CNI before its netns goes.
- **A crashed container stops advertising its services** — and its log run is closed with the exit code, showing its last line.
- **Re-saving an unchanged app config no longer asks for a restart** — a save that sends the same mounts and devices leaves "Restart required" off (app-specific settings, env changes and a failed reload still flag it), and a rejected reload leaves the badge as it was.
- **App containers refuse raw mount edits** — adding or deleting a mount, zip upload, init and data delete on an app's mounts answer `APP_CONFIG_ONLY`.
- **Mount changes report `requiresRestart` as true/false** — never `null` on a stopped container.
- **No orphan folder when a tiny-samba share moves to a storage mount** — its local `files/share-<name>` is deleted on save (also when renamed in the same save), and the save asks first in "Delete share data?".
- **"Restart required" follows a restart done elsewhere** — an open container page drops the badge.
- **Deleting a container clears its backup status.**
- **A drive mounted twice shows as Wisp's** — a removable disk also automounted elsewhere reads as mounted at its `/mnt/wisp` path.
- **One self-update at a time** — a second install while one is running answers 409.
- **Same-name library uploads no longer overwrite each other** — the second one is refused (409).
- **Actions on one workload don't block another** — a slow start on one VM or container leaves the others' buttons enabled, and its error shows only on that workload.
- **Change-password is rate-limited** — wrong current passwords count against the login attempt limit.
- **The dev backend listens on localhost only.**
- **`runtime.env` is honoured by a backend started by hand** — including a `WISP_CONFIG_PATH` set there.
- **Malformed URLs get the usual error shape** — `{ error, detail }` instead of Fastify's own.
- **A live stream stops on a 404** — e.g. a deleted container's log stream no longer retries forever.
- **A hung avahi no longer stalls mDNS or the restart policy** — avahi calls give up after 5 s, and a crashed container restarts on time.
- **Backup completion no longer reveals the host path.**
- **Library symlinks can't point a VM outside the allowed folders** — disk and ISO paths are checked after following symlinks.
- **Settings refuse invalid values** — a relative path, an unknown backup mount or an incomplete enabled single sign-on answers 422 instead of being saved as a default or silently disabled.
- **Nothing waits forever any more** — every outbound request and subprocess has a bound: libvirt, containerd and avahi calls, downloads (connect, headers, a stalled body), helper scripts, consoles and the web UI's requests; size-dependent work (disk converts and copies, backup and restore archives, image decompression) is stopped only when it stops making progress.

## 2026-10-30 (v2.6.0)

### New Features
- **Stay signed in while you use Wisp** — the browser session now lasts 7 days and is extended on use, so you are signed out only after 7 days of inactivity instead of every 24 hours.

## 2026-10-23 (v2.5.2)

### Bug Fixes
- **Host no longer renamed to `<host>-2.local` after OS updates** — install and update set avahi's `publish-aaaa-on-ipv4=no`, avoiding an avahi bug where an address change while it announces the host name (an unattended upgrade restarting avahi and networkd together, or a reboot) makes it conflict with itself. A host already renamed needs `systemctl restart avahi-daemon` once.

## 2026-10-17 (v2.5.1)

### Bug Fixes
- **SMB backup share is owner-only on the host** — the share set as the backup mount is mounted with file mode `0600` / folder mode `0700`, so local accounts can't read backups through `/mnt/wisp` (the share ignores chmod, so 2.5.0's tightening couldn't apply there). Takes effect the next time the share is mounted: unmount and mount it in Host Mgmt after updating.

## 2026-10-16 (v2.5.0)

### Removed
- **VM snapshots** — create, list, revert and delete are gone (Snapshots section, API routes, MCP `get_vm` snapshot list). To keep a point to return to, take a backup; deleting a VM that has snapshots made outside Wisp (`virsh`) still works.
- **VM cloning** — to copy a VM, back it up and restore the backup as a new VM.
- **VM restore-in-place** — VM backups restore as a new VM only; to roll a VM back, restore as new, then delete the old VM. Container restore-in-place is unchanged.
- **Old VM backup folder layout** — backups under `<destination>/<vm>/<timestamp>` (before the `vms/` folder) are no longer listed, restored or deleted; every backup since then lives under `<destination>/vms/`.

### Bug Fixes
- **Container secrets and backups are owner-only** — `container.json` (which holds secret env values), container directories and every VM and container backup are now `0700`/`0600`; existing ones are tightened on update (migrations 0005, 0006). A backup mount that isn't mounted during the update is skipped: run `chmod -R go-rwx <root>/containers <root>/vms` on it by hand.
- **VM restore validates the backup** — a backup whose `domain.xml` points devices at host files or devices (CD-ROM, NVRAM or firmware outside the VM folder or image library; block, lun or network disks; PCI host devices; folder shares; QEMU command-line extensions, …), or whose payload files are symlinks, is refused (422 `BACKUP_INVALID`). USB passthrough by vendor/product id is kept.
- **Disk images are read with a fixed format** — creating a VM from, attaching or resizing an image with a backing file, an external data file, or a format other than qcow2/raw (e.g. vmdk) is refused; an attached raw image is now defined as raw.
- **One operation per container at a time** — start, stop, restart, delete, rename, backup, restore and app saves on the same container are refused (409 `CONTAINER_BUSY`, naming the running operation) while another runs; a restart-policy start waits and retries, autostart and scheduled backups skip a busy container.
- **VM operation lock covers every edit** — config edits, disk attach/detach/resize/bus, CD-ROM, USB and cloud-init changes are refused (409 `VM_BUSY`, naming the running operation) during a backup, and the VM page disables them; a rename reserves the new name so two renames can't race for it.
- **Live container logs** — every line is delivered exactly once (lines were duplicated and dropped).
- **Short image refs** (`nginx:1.27`) set through edit or MCP no longer break every start; they are stored normalized, like on create.
- **Container console** — reconnects are bounded, `exit` ends the session instead of opening a new shell, and an expired session sends you to sign-in. The VNC console now sees how its connection closed, so an expired session goes to sign-in there too.
- **Container command with quoted arguments** — the command override is edited with shell-style quoting and shown the way it is parsed, so a command set through the API is no longer changed by the next save.
- **Updates roll back a release that doesn't come up** — the updater waits up to 90 s for the new release to answer before reporting success, and rolls back otherwise (takes effect from the update after this one, since the previous updater runs it).
- **Migrations can't succeed without seeing state** — if libvirt or containerd is unreachable during an update, the migration fails and the update rolls back instead of recording an empty run as done; the runner reads `runtime.env` first, and `--dry-run` changes nothing.
- **SSO settings need a browser session** — API tokens can no longer change the OIDC configuration (an admin token could repoint SSO to its own provider and sign in as a full browser session), and changing the issuer or client ID requires re-entering the client secret, so the saved one is never sent to a different provider.

## 2026-10-16 (v2.4.0)

### New Features
- **State migrations on update** — the updater brings state earlier releases wrote up to date (VM console listen address, cloud-init file modes, app secret files — tiny-samba passwords and zot keys, now written `0600` — …), records each in `config/migrations.json` and logs every change; a running workload that needs a restart for it shows Restart required. The restart-required flag is now a timestamp checked against the real process start: it survives Wisp restarts, VMs show it too (VM uptime fixed alongside), and existing container flags are converted (migration 0001).
- **Secret file mounts** — mark a container file mount secret to make its content write-only (replace or clear, never read back, like secret env vars); its file is stored `0600` on the host. App secret files — tiny-samba passwords, zot `htpasswd`/session keys and its OIDC config — are covered automatically; non-secret app files like the Caddyfile are readable again but still only change through the app's settings.
- **Containers run under Docker's default seccomp profile** — the standard syscall filter (blocks e.g. `mount`, `unshare`, kernel keyring) on top of the existing capability set.
- **Restart-policy countdown** — a container waiting out a restart backoff shows "Restarting in N s", and Stop cancels the pending restart.
- **Container restart policy is enforced** — a container that exits on its own is restarted per its policy (`on-failure`, `unless-stopped`, `always`) with backoff from 1 s up to 5 min; stops from Wisp are never undone. Most containers use the default `unless-stopped`, so any running container that exits by itself (including one-shot commands) now comes back.

### Bug Fixes
- **Container mount file and zip uploads no longer hang** — the upload is staged to disk while the request is read (it hung on any file larger than ~70 KB before, and on every file after the multipart dependency update).
- **Every route declares its own access level** — public, session, read, admin or MCP — and one check enforces only that declaration; a route without one is admin-only, development refuses to start if any route is undeclared, and `npm run route-access` prints the table. Read tokens can no longer fetch raw mount file content, and API tokens on consoles now get 403.
- **Auth can't be skipped with an encoded path** — the auth hook now decides on the matched route, so `/%61pi/...` and `/%77s/...` no longer reach API and console handlers without a session (affected every earlier version).
- **VM consoles listen on localhost only** — new VMs and Graphics edits bind VNC/SPICE to `127.0.0.1` instead of every interface; Wisp's console proxy is the only way in. Existing VMs are moved to `127.0.0.1` automatically on update (migration 0002); a running VM shows Restart required and switches on its next full stop/start.
- **VM names must start with a letter or digit** — `.`, `.foo` and names with surrounding spaces are rejected, and backup deletes refuse anything that resolves to a destination root, so neither can wipe the VM or backup directory.
- **App-managed container files stay private** — the raw mount-content routes refuse files an app generates (zot keys, tiny-samba passwords); configure the app instead.
- **Cloud-init files with the password hash are 0600** — on save and restore; existing files are tightened automatically on update (migration 0003).
- **Container restore validates the archive** — mounts and devices in a backup's `container.json` go through the normal validation, and GPU devices must be render nodes.
- **Privileged helpers confine their paths** — `wisp-cni` only runs plugins from `/opt/cni/bin` with a config file owned by the caller; `wisp-mount` only unmounts and removes paths under `/mnt/wisp`.
- **Kept VM directories are never overwritten** — creating, cloning or restoring a VM under a name whose directory still exists (e.g. after *Delete VM, keep disks*) is refused with a 409 naming the path, creating over an existing VM no longer rewrites its cloud-init, and a failed create or restore leaves no half-made directory.
- **VM backups are all-or-nothing** — a failed backup removes its partial folder (only folders with a manifest are listed), restore-in-place stages every file before swapping it over the live disks, and two backups in the same second no longer share a folder.
- **One operation per VM at a time** — start, delete, backup and restore-in-place on the same VM are refused (409 `VM_BUSY`) while another runs; the VM page disables the conflicting buttons.
- **Multi-destination VM backups finish at the end** — completion is reported only after the last destination, a later destination's error stays visible, and progress names the destination being written.
- **Editing a running VM keeps pending changes** — config edits build on the saved definition, so a second edit no longer reverts an earlier change waiting for a restart (memory, vCPUs, …).
- **Adding a disk never overwrites one** — invalid or occupied slots and running VMs are refused before anything is created, and new disks take the next free `disk<N>.qcow2`.
- **Renaming a tiny-samba share keeps its files** — the share's data moves with it, and removing a share asks before deleting its data.
- **Deleting a container but keeping its files leaves no ghost** — it disappears from the list (only `files/` stays), and creating a container over kept files is refused instead of overwriting or wiping them.
- **Mounts are detected exactly** — a share under `/mnt/wisp` no longer counts as mounted because a parent such as `/mnt` is a mount point (shares auto-mount again and backups no longer land on local disk), and mount paths with spaces are recognised.
- **Downloads can't crash the backend** — a full disk or two same-name downloads fail the job (or take a ` (n)` name) and leave no partial file; the same for the self-update download.
- **HAOS downloads fail on a corrupt archive** — instead of saving a truncated image as success, and no hidden `.haos_download_*.xz` temp files are left.
- **Lost libvirt connection retries** — reconnects back off up to 30 s instead of crashing the backend.
- **Errors no longer blank the app** — a failed host-stats read keeps the last values on screen, and any render error shows a Reload screen instead of a white page.
- **Fast switching stays on the right workload** — a late response for the previously selected VM or container (config, log runs, Image Library filter) is dropped instead of replacing the current page.
- **Wrong current password doesn't log you out** — Change password shows an inline error (422) instead of ending every tab's session.
- **Closing a tab or console mid-connect leaks nothing** — streams and consoles that close while still setting up release their timers, subscriptions, VNC connections and container shells.
- **Hung app reloads are killed** — a reload command that exceeds its timeout is killed and reaped instead of lingering in the container.
- **Open container consoles don't stall the backend** — console I/O no longer holds a worker thread, so four idle consoles can't freeze file, DNS and crypto work or block service shutdown, and a failed console start leaks nothing.
- **Progress streams stay small** — backups and downloads report once per percent, reconnecting tabs replay a short history, and finished jobs stay visible for 5 minutes after they finish however long they ran.
- **Container backups to several destinations finish at the end** — like VM backups: per-destination progress, completion only after the last destination, later errors surfaced.
- **Rename and clone respect a running backup or restore** — renaming a VM, or cloning it, is refused (409) while a backup, restore or clone of it runs.
- **OS upgrades never wait for input** — apt runs non-interactively and keeps locally modified config files, instead of hanging until the timeout killed dpkg.
- **Arch update checks don't touch the system package database** — they sync into a scratch copy, so they can't set up partial upgrades.
- **Server setup on Debian uses Docker's Debian repo** — Ubuntu derivatives use the Ubuntu repo, and a repo apt can't use is removed again.
- **Image-update badges from every check** — the hourly and MCP image checks now surface updates, not only the manual check.
- **Backups after a live snapshot hold the whole disk** — a disk running on a snapshot overlay is flattened into a standalone image in the backup; before, the backup held only the small overlay file and couldn't be restored on its own (affected every earlier version).
- **Cloud-init seed rebuilt on restore** — backups no longer silently drop `cloud-init.iso` (libvirt owns it after first boot); they keep `cloud-init.json` and restore rebuilds the ISO from it. Restored VMs may regenerate SSH host keys once (new cloud-init instance id).
- **Restore in place refuses a VM with snapshots** — instead of leaving snapshots that no longer match its disks; delete them first.
- **`.local` names don't silently stop resolving after back-to-back starts** — avahi 0.8 leaves a name stuck mid-probe when an interface disappears (an upstream bug Ubuntu still ships); Wisp now re-publishes stuck names whenever it removes a container network or a VM stops. Interface removals Wisp doesn't cause aren't covered.
- **Backing up a running or paused VM is refused up front** (409) instead of starting a job that fails and logs an error with a stack trace.
- **Containers resolve the host's own `.local` name reliably** — the container DNS forwarder answers it from the bridge addresses instead of asking avahi (fixes intermittent `no such host` bursts, e.g. Caddy → `wisp.local`), never hands out link-local addresses, and relays TCP queries over TCP.
- **VM and snapshot names like `007` work** — numeric-looking names and values (disk serials, WWNs) are kept verbatim instead of being parsed as numbers.
- **VM CPU % never goes negative** after a VM shut down from inside the guest is started again.
- **Disk changes, backups and restore-in-place require a fully shut-off VM** — consistently, across every path.
- **Live snapshots never share a memory file** — names differing only by space, dot or underscore get distinct `.mem` files.
- **HAOS download shows its decompression phase** instead of sitting at 100%.
- **Container `.local` names follow reality** — not published for stopped containers or with Local DNS off, not left published after a crash, and a failed start no longer leaves mDNS services advertised.
- **Config edits during a container start are kept** — saving while a container waits for DHCP is no longer reverted when the start finishes.
- **Storage mount sources are re-checked at start** — a symlink can no longer make Wisp create directories or bind paths outside the share.
- **Image refs with a registry port or `localhost` work** (`nas:5000/app`, `localhost/app`), and local-only images can be deleted from the image library.
- **Container log history opens instantly** on very large logs (tail read instead of the whole file).
- **Creating an app container no longer logs a spurious failure**, and two container backups in the same second no longer collide.
- **SMB saved-password indicator shows again** in Settings.
- **SSO hardening** — a flood of SSO login starts no longer blocks SSO for 10 minutes, and the redirect URI comes from the Advertised URL when set, not from the request's Host header.
- **Invalid requests say what was wrong** — `{error, detail}` instead of a bare "Bad Request".
- **Container PATCH rejects a flat `env` map** again, so it can't wipe secret environment variables (use `envPatch`).
- **Encoded unknown API paths return a JSON 404**, and a missing `/assets/*` file returns an uncached 404 instead of the app page cached for a year.
- **Signing out with SSO enabled stays signed out**, in this tab and others.
- **Dialogs survive drag-selecting** text that ends outside them.
- **Clearing a stored secret's field keeps the secret.**
- **Finishing a create doesn't pull you away** from the page you moved to.
- **A disconnected console stays disconnected** when the tab becomes visible or the network returns.
- **SMB Test connection uses the stored password** after editing the share path.
- **Finished jobs leave the tray 5 minutes after they finish**, and job progress streams connect at once and close after the final event.
- **Log marker label uses an in-app dialog** instead of the browser prompt.
- **Closing a container console removes its shell from containerd.**
- **Backup status survives self-updates** — stored in the install's `config/`.
- **Fresh installs get container DNS immediately**, and container DNS setup no longer fails (and rolls an update back) when networkd creates the stub interface at the same moment.
- **Updater rollback restores host setup too** (helpers, sudoers, units), rolls back on timeout, accepts a deploy group not named after the user, and rejects staging paths that resolve outside the updates directory. These take effect from the update *after* this one; a host whose deploy group isn't named after the user must re-run `install.sh` once.
- **Host network throughput counts physical NICs only** (no double counting through bridges and VM/container ports), and filesystem "available" excludes root-reserved space (matches `df`).
- **SMART reads don't wake sleeping disks** — they show as "Sleeping".
- **CPU power (RAPL) access survives reboots** — existing installs: re-run `scripts/linux/setup/rapl.sh` once.

## 2026-09-05 (v2.3.0)

### New Features
- **Dark mode — the Dusk theme** — deep spruce surfaces with the teal accent doing the lighting: running workloads glow (Home lanterns, sidebar and detail-header icons), consoles and native controls follow the theme, and every text/status color holds WCAG AA. Follows the OS setting by default with a Light/Dark/System control in the top bar; the choice is remembered per device.
- **Full VM/container management from a phone** — the Env, Disks, Network interfaces, and Mounts sections now add/edit through modal form editors at every screen size (previously read-only below `sm`), matching the Host Mgmt pattern; tables restack their columns on phones so nothing scrolls sideways.
- **Single-choice controls are radio pills app-wide** — the full-width segmented bars (VM Advanced, OS Type, NIC model, restart policy, disk add mode) became content-sized accent pills matching the Boot Order chips; the expanded Advanced section is roughly half its old height.

### Bug Fixes
- **Jellyfin media libraries edit in a modal** — the cramped one-line label/source/sub-path inputs became read-only rows with a modal form editor, which also removes the section's horizontal scroll on phones; the published URL field joins the standard input styling.
- **Container General wraps predictably on phones** — dividers hide below `sm`, Restart Policy takes its own line, and Auto Start + Auto Backup pair on theirs, instead of wrap-dependent stray separators.
- **Caddy hosts editable on phones** — the wildcard domain shows once above the table instead of repeating in every row, the column is labeled Hostname, the hostname/target inputs get real widths with tighter gutters on phones, and on desktop the inputs are capped while the table stays full width with the delete action at the right edge like every other panel.
- **Container pages show their header instantly** — opening a container seeded nothing while VMs painted from the sidebar data, so a stalled phone connection left containers on a full-page loader (up to a minute) while VMs looked fine; the container panel now seeds the same way, with only the section body waiting on the config fetch.
- **Host header works on phones** — the power buttons are square icon buttons on the title row (matching workload action buttons) and the tab strip gets its own full-width line; the Software tab's update dot sits before the label and mirrors onto the host icon so it's visible without scrolling the strip.
- **OIDC redirect URI readable on phones** — the callback URL renders as a wrapping summary box instead of a single-line field that truncated it.
- **Create VM no longer warns in the console** — the NIC draft rows synced to the parent form from inside a state updater, which React flags as a render-phase update.
- **VM General section layout** — Auto Start sits next to DNS, the Linux/Windows selector is content-sized instead of stretching across the row, and on phones the section stacks as three tidy lines: name + toggles, CPU + RAM paired, OS type.
- **Tapping a field no longer zooms the page on iOS** — form controls render at 16px on touch devices, below which Safari auto-zooms on focus and never zooms back out.
- **Beta channel note on its own line** — the Wisp Update card's "Beta channel — pre-releases included." note no longer runs into the version sentence.

## 2026-08-25 (v2.2.0)

### New Features
- **Beta update channel** — a host can opt into pre-releases from the Wisp Update card (Host → Software): `release.sh <x.y.z-beta.N>` cuts a GitHub prerelease that only beta hosts are offered via self-update, and the later stable release converges every host back onto the same version.

## 2026-08-17 (v2.1.1)

### Bug Fixes
- **Container `.local` names resolve instantly on dual-stack clients** — Wisp now observes the SLAAC IPv6 a container's netns picks up from the LAN's router advertisements, persists it as `network.ip6`, and publishes it as an AAAA record beside the A record; previously the unanswered AAAA query stalled macOS resolvers ~5s per lookup. The in-process container DNS forwarder answers per-family for Wisp-published names too.

## 2026-08-11

### New Features
- **The top-bar Wisp brand is a Home button** — clicking the glyph or wordmark returns to `/host/home` from anywhere; the sidebar's Host row keeps opening Overview, the host's own page.

## 2026-08-11 (v2.1.0)

### New Features
- **Home page** — a new first host tab (and the app's landing page) showing launcher tiles for every service this Wisp publishes, derived with zero configuration from app-container URLs (Caddy hosts, Jellyfin, zot) and declared `_http(s)._tcp` mDNS services, joined back to their workloads for live state; the "Lanterns" design lights running services and dims sleeping ones, and an inline edit mode adds groups, renames, icons, and manual links.
- **Backlog returns to the repo** — `docs/BACKLOG.md` holds backlog and ideas; all kora references removed from `CLAUDE.md`, specs, and plans, and stale "Coding Rules (in kora)" pointers now reference `docs/CODING-RULES.md`.

### Bug Fixes
- **Home edit-mode polish** — dialogs opened from a tile (icon picker, delete confirm) no longer anchor to the tile, flicker on hover, or hide under neighbours: the tile's hover lift created a transformed ancestor that hijacked their fixed positioning, and is now disabled while editing. The move-to-group popover opens to the right so it can't clip off the panel's left edge; group headers are larger; the icon is changed by clicking the tile's icon itself (Palette button dropped); and the icon catalog gains the Wisp brand glyph.
- **Dependency security updates** — `npm audit` clean in both packages: backend `@fastify/static` 9→10 (path-traversal and route-guard-bypass advisories; traversal now answers 403, verified), plus in-range bumps for `find-my-way`, `js-yaml`, `undici`, and frontend `react-router`, `dompurify`, `nanoid`, `postcss`.

## 2026-08-01 (v2.0.3)

### Bug Fixes
- **Host no longer renames itself to `<host>-2` on a network reconfigure** — v2.0.1 declared the mDNS stub IP in br0's own networkd unit, so a reconfigure left br0 momentarily holding only that link-local address; avahi published it as the host's address, conflicted with its own re-announcement, and renamed the host, breaking everything that resolves `<host>.local`. The stub IP now lives on a dedicated `wisp-dns0` dummy interface, independent of br0's lifecycle, so neither failure mode can occur. Stale br0 drop-ins are removed automatically.

## 2026-07-31 (v2.0.2)

### New Features
- **One setup step list for install and update** — new `scripts/linux/setup/common-steps.sh` holds the steps both paths run (container DNS host config, privileged helpers) and is called by `setup-server.sh` and `wisp-updater` alike, replacing the updater's hand-picked subset. Because the updater invokes it from the freshly swapped tree, a step added there reaches installs and updates at the same time instead of one release late.

### Bug Fixes
- **`container-dns.sh` aborted before writing anything** — the br0 network-unit lookup piped `networkctl` into an `awk` that exits on first match; the resulting SIGPIPE became the pipeline's status under `set -o pipefail` and killed the script via `set -e`, silently. Shipped in v2.0.1, where it also skipped the container resolv.conf. Both that lookup and the address check now capture output first instead of piping.
- **`release.sh` next-steps hint names real remotes** — it printed `git push origin <tag>`, a remote this repo does not have; it now prints an explicit branch+tag push line per configured remote.
- **Updater self-replacement documented** — `docs/spec/UPDATES.md` records that `wisp-updater` changes take effect one release late (the running process keeps its old inode through the atomic-rename refresh), so a newly added step does not run on the release that introduces it. Seen with v2.0.1's `container-dns` step.

## 2026-07-31 (v2.0.1)

### New Features
- **Project rules live in the repo again** — `CLAUDE.md` carries the full agent rules (triage, plans, verification, debugging, docs sync, git, deployability, shell-exec allowlist), coding principles return as `docs/CODING-RULES.md`, and the stack map merged into `docs/TECHSTACK.md` → renamed `docs/TECH-STACK.md`. Kora keeps the backlog, ideas, and the project overview. Stale `.cursor/rules` and architecture-tree references fixed.
- **`npm run check-imports`** — dependency-free scan verifying every relative import under `backend/src` resolves, so a file move can't leave a stale dynamic import that only surfaces as a 500 on one route. Required after any backend move or rename.
- **Restart-required config changes documented** — new `docs/spec/CONTAINERS.md` § Config changes that need a restart: the `RESTART_FIELDS` set, the persisted `pendingRestart` flag and its amber badge, why env/secret edits only reach the process on restart, and why app-container reloads are skipped when env changed. The `pendingRestart` schema row was narrower than the code.

### Bug Fixes
- **Container DNS no longer dies when systemd-networkd restarts** — the mDNS stub IP (`169.254.53.53`) was a runtime-only address on br0, so any networkd restart (an unattended systemd upgrade is enough) flushed it. The forwarder's socket stayed bound to the vanished address and silently black-holed *every* container DNS query — not just `.local` — until wisp restarted. The address is now declared to networkd via a drop-in on br0's `.network` unit, and `wisp-updater` re-runs `container-dns.sh` so existing installs pick it up.
- **Deleting a VLAN bridge works again** — the in-use check imported the VM and container managers by their pre-refactor paths, so every delete failed with `ERR_MODULE_NOT_FOUND`. Creating one was unaffected, since the imports are dynamic and only that path runs them.

## 2026-07-20

### New Features
- **OS Upgrade applies everything on Debian** — the Upgrade button now runs dist-upgrade, so kept-back packages that need new dependencies (kernel meta jumps) install too; the pending count matches exactly what Upgrade will do.
- **Project rules migrated to kora** — `CLAUDE.md` is now a thin pointer; agent/coding rules, the stack overview, and the backlog live in kora (`docs/CODING-RULES.md`, `docs/WISP-RULES.md`, `docs/BACKLOG.md` removed; `docs/TECHSTACK.md` keeps the inventory tables).

### Bug Fixes
- **Accent-colored text meets WCAG AA** — links, active tab labels, badges, and XML highlighting use a darker accent-text token on every surface; icons and filled buttons keep the brand accent.
- **DataTable numeric min-width prop removed** — it never generated CSS (tables always sized by natural content width); the working class-string path is renamed `minWidthClass`.

## 2026-07-15

### New Features
- **Host Mgmt works fully on phones** — SMB shares, removable drives (including adopting detected drives), and VLAN bridges now create/edit through modal editors instead of desktop-only inline table rows; add, edit, and delete are available at every screen size. The SMB editor gains an in-form Test connection with visible result. Mount state is a dot next to the name (Status column dropped), and on phones row actions expand under the row on tap — no more horizontal scrolling.
- **Container mount disk usage** — the Mounts table shows each mount's host-side data size; new `GET /api/containers/:name/mounts/usage` and MCP read tool `get_container_mount_usage` let agents spot growing data directories.
- **VM and container General sections unified** — container CPU/RAM sit next to the name (VM-style compact fields), Run as Root and Restart Policy join the command row, and DNS (Local DNS) plus Auto Start / Auto Backup now live in General for both workload types; all labels and controls on aligned rows.
- **Backups panel lists only workloads that carry a backup** — VMs/containers with zero backups are hidden (start their first backup from the workload page); failed last attempts and in-flight backup jobs still get a card.

## 2026-07-14 (v2.0.0)

### New Features
- **Backups panel regrouped per workload** — one collapsible card per VM/container (including ones with no backups yet, and orphaned backups of deleted workloads) with last-backup status dot, manual/scheduled origin badges, auto-backup badge, counts, and a Back up now button.
- **Restore in place** — a backup can now overwrite the workload it was taken from (stopped VMs and containers), preserving name and network identity, with an optional safety backup of the current state first and typed-name confirmation.
- **Backup failure visibility** — the last backup attempt per workload (including failures, e.g. an overnight scheduled run) is persisted and pushed live to the UI; stale-backup warnings for auto-backup containers.
- Live Backups tab — the panel refreshes itself when scheduled backups run, backups finish, or retention prunes (new `backups` topic on the multiplexed events stream).

## 2026-07-14 (v1.9.1)

### Bug Fixes
- **VM/container pages and Host Mgmt no longer hang when Wisp is accessed directly over plain HTTP (no reverse proxy)** — the five always-on SSE streams are consolidated into one multiplexed `/api/events` stream; browsers allow only 6 HTTP/1.1 connections per origin, and the dedicated streams exhausted the budget so any further request queued in the browser forever.

## 2026-07-14 (v1.9.0)

### New Features
- **Back up running containers without stopping them** — the container's task is paused (frozen) for the seconds the archive takes, then resumed; connections and process state survive. The "stop the container first" requirement is gone.
- **Scheduled container backups** — new Backup Scheduler section (Host Mgmt) runs a daily backup of every container with the new Auto Backup toggle, at a set time, to the configured destinations.
- **Backup retention** — scheduled backups keep the newest per day for N days plus one per week for S weeks; manual backups are never auto-pruned.
- **Crash safety** — a container left frozen by an interrupted backup is resumed automatically at the next backend start.
- Container General section reordered: Run as Root now sits before Restart Policy; Auto Backup joins after Auto Start. Agent tools (MCP) expose the new flag.

## 2026-07-12

### New Features
- **Caddy: Cloudflare DNS is an explicit toggle** — DNS-01 directives and the token env var are only generated when the user asserts their image ships the cloudflare module; the stock `caddy:latest` image stays usable for plain proxying, and the token field appears only with the toggle on. Existing configs with a token read as enabled.

### Bug Fixes
- **Readable text everywhere** — muted labels, secondary text, and solid status colors darkened to WCAG AA contrast on all surfaces; small labels were washed out, especially on mobile.
- **SMART disk warnings show in warning color** — the row referenced a color token that doesn't exist.
- **Rejected app reloads no longer poison the persisted config** — when a running app refuses a config reload, the stored config and generated files roll back to the last accepted state instead of the next restart booting into a config the app already rejected.
- **Single version source** — the Host panel reads the same version as self-update and LAN discovery.

## 2026-07-11

### New Features
- **Generate secret env values in one click** — secret rows in a container's Environment Variables get a dice action: confirm dialog shows a random value (openssl-rand-hex-32 style) with a one-time copy, Apply fills the row, row Save rotates the secret.

## 2026-07-10 (v1.8.5)

### New Features
- **Agent deploys over MCP** — seven admin-scoped tools on top of the read layer: deploy a container (image + env + limits; secret env values stored write-only), update a container's image, start/stop/restart, run the image update check, and edit app configuration **filtered per app** — an agent can add a Caddy reverse-proxy host row but can never touch the domain, ACME email, or Cloudflare token, and other apps stay agent-read-only. No deletes, no VM changes, no mounts or root via MCP.

## 2026-07-10 (v1.8.0)

### New Features
- **API tokens** — scoped bearer tokens for scripts and coding agents, managed in Host → App Config. Read-only tokens can only read; admin tokens can change state. Shown once at creation, stored hashed, revocable at any time. Tokens can never open consoles, change the password, or manage other tokens, and rotating the login password doesn't break them.
- **MCP endpoint** (`/mcp`) — coding agents can inspect the deployment over the Model Context Protocol using an API token: a one-call deployment overview (every VM and container with LAN IP, mDNS name, and app template), per-workload detail with all secrets masked (including app configs, e.g. Caddy's exposed hosts), container logs, image inventory with update flags, live host stats, and the hardware inventory. Register with `claude mcp add --transport http wisp https://<host>/mcp --header "Authorization: Bearer <token>"`.

## 2026-07-08 (v1.7.1)

### Bug Fixes
- **Saving an app container's environment variable failed instead of asking for a restart** — v1.7.0 correctly worked out that a restart was needed, then tried to live-reload anyway. Adding Caddy's Cloudflare token hit this: the reload wrote a config referencing a variable the running process didn't have yet, and Caddy rejected it. The reload is now skipped outright when an environment variable changes.
- **Reload errors were cut off before the useful part** — the app told you why it refused the config in its last line, and Wisp showed you the first 500 characters of startup chatter.

## 2026-07-08 (v1.7.0)

### New Features
- **Zot registry: OIDC single sign-on** — configure it on the zot container's Overview panel: issuer, client ID/secret, scopes, and which claim becomes the username. Adds a sign-in button to the registry's own web UI. Password users keep working alongside it, so `docker login` and an unreachable identity provider both still have a way in. API keys are enabled automatically, since `docker login` can't follow an SSO redirect. Note that zot contacts the provider at startup and won't start without it.

### Bug Fixes
- **Zot's user table couldn't be edited after the first save** — adding, renaming or removing a user failed with "requires a password" unless you retyped every other user's password.
- **Caddy silently discarded its Cloudflare API token** on any unrelated save (adding a host, changing the domain), breaking the DNS-01 challenge at the next certificate renewal.
- **App containers reported a successful reload after an env var changed, but the change never took effect** — environment variables are fixed when a container starts, so no live reload can apply them. Wisp now asks for a restart. Most visible on Caddy: adding the Cloudflare token appeared to work while certificate issuance stayed broken.

## 2026-07-08 (v1.6.1)

### Bug Fixes
- **Stale lists after the app sat in the background** — reopening the home-screen app (or any tab suspended or offline for a while) kept showing the workloads, states and job progress it had when it went away, for up to a minute and a half. Every live stream now reconnects the moment the app is foregrounded or the network returns, and reloads a fresh snapshot.
- **Sidebar sections never refreshed** — creating, renaming, reordering or reassigning a section only showed up after a full page reload, so a phone app left open kept the layout it saw at launch, and two open clients never saw each other's changes. Sections now stream like VMs and containers.
- **The container stats bar couldn't be scrolled on iPhone** — launched from the home screen, the pill row sat inside the bottom system gesture band, so swiping it opened the app switcher instead of scrolling. App chrome now clears the home indicator, and the landscape notch.
- **A container's mDNS name and IP stayed missing until you switched workloads** — both are assigned after the container starts, but the stats bar read them from a config snapshot taken before that. They now arrive on the stats stream.
- The release script now bumps each `package-lock.json` alongside its `package.json`; both lockfiles had been stuck at `1.2.4` since that release. Corrected in the tree as well.

## 2026-07-08 (v1.6.0)

### New Features
- **Offline app shell** — a service worker caches the app shell, so launching Wisp from a phone's home screen while away from the VPN shows a "Can't reach Wisp" screen with a Retry button instead of a blank page. It reconnects on its own once the server is reachable (on retry, on network return, and when the app is reopened). Requires HTTPS, as service workers only run in a secure context; plain-HTTP installs are unaffected and simply run without it.

### Bug Fixes
- **Blank page when the backend was unreachable** — protected routes rendered nothing while silently retrying, with no message and no way to recover. They now show the unreachable screen, distinguishing a network failure from a server error, and never leave the page empty while a slow check is in flight.
- **App hung on a white screen instead of failing** — a dead VPN swallows the connection rather than refusing it, so both the initial page load and the session check waited out the OS connect timeout (~75 s on iOS). Both are now bounded.
- The login page reports "Can't reach Wisp. Check your VPN or network connection." instead of the browser's raw `fetch` error.
- The SPA shell served on deep-link refresh had no `Cache-Control` header and could be heuristically cached by the browser, outliving an update.

## 2026-07-08 (v1.5.0)

### New Features
- **Single sign-on (OIDC/SSO) login** — sign in through an OpenID Connect provider (e.g. Pocket ID) instead of typing the password, configured under Host → App Config → Single sign-on (issuer, client ID, client secret). Wisp stays single-user and the password remains as a backup; access control is delegated to the provider. The login page auto-redirects to SSO when enabled and offers a "Sign in with SSO" button (with password fallback) if a sign-in is cancelled or the provider is unreachable. Authorization-code flow with PKCE; ID tokens verified against the provider JWKS with no new dependencies.
- **`trustedProxies` config for reverse proxies on another host** — set proxy IPs/subnets in `wisp-config.json` so Wisp honors `X-Forwarded-Proto`/`-For` from a non-loopback TLS proxy (Caddy/Traefik/nginx). Fixes the `Secure` cookie flag and the `https` scheme of the OIDC callback URL when TLS terminates on a separate host/container.

## 2026-07-06 (v1.4.0)

### New Features
- **Mobile-friendly layout** — below 1024px the sidebar becomes a drawer with a hamburger toggle, lifecycle/table actions are always visible with larger touch targets, detail headers wrap, dialogs get gutters, and Wisp is pinnable to a phone home screen (web manifest). Consoles stay desktop-only.
- **Mobile polish** — full-width drawer under the top bar on phones (hamburger toggles to an X), Host Overview network as stacked two-line rows without horizontal scroll, no-wrap host tabs.
- **Hardware inventory slimmed** — device-kind icons replace the Type column (full type in tooltip); on phones only Device renders, with vendor (first word) and temp stacked underneath — no horizontal scroll. Desktop keeps full Vendor/Driver/Address/Temp. Nested drives keep the `└` marker without indent.
- **Tables align flush with card padding everywhere** — the shared table scroll wrapper cancels the cells' edge inset, removing the double indent inside every section card.
- **Two-row top bar on phones** — brand and actions on the first row, host stats pills full-width on their own second row; update cards (Wisp/OS) stack text above buttons on mobile and the OS update description is shorter.
- **Image library fits phones** — name + actions as the only columns below `sm`, with type, size, and modified stacked under the name; digest is desktop-only.
- **Host Mgmt works on phones (read-only + mount toggle)** — SMB shares and removable drives show label/share (or fs) and status/mount-path on two lines with a mount/unmount toggle; network bridges are read-only; add/edit/delete/adopt are desktop-only (deferred to a future modal editor). Backup form stays editable.
- **VM detail mobile polish** — cloud-init is view-only on phones (summary shown, edit/regenerate/configure hidden below `sm`); USB detach and container GPU device controls get larger touch targets.
- **VM/container action bar fits phones** — below `lg` the header actions become a full-width horizontally-scrollable row (primary actions leftmost, nothing dropped); the VM's redundant Overview tab strip is hidden and View XML is desktop-only; containers keep their Overview/Logs tabs.
- **VM/container detail sections read-only on phones** — Container Env stacks to no-scroll single-column read-only rows; VM Network interfaces stays one line per NIC with only the Actions column dropped below `sm`; VM Disks drops its Image type + Actions columns (Disk/Size/Image/Bus remain); Container Mounts keeps Edit-file/Upload while hiding inline field editing and add controls. VM Network's duplicate "stop the VM to edit" lock badge is dropped (note below the table kept). USB hides the ID column below `sm` and shows bare bus/device numbers instead of repeating the labels.
- **Teal identity refresh** — new "Will-o'-the-Wisp" palette (luminous teal accent, teal-tinted neutrals), soft-tint tokens replacing hand-rolled color washes, gradient brand glyph, bundled display font for wordmark and login, refreshed favicon.
- **LAN auto-discovery of Wisp instances** — each instance announces a `_wisp._tcp` mDNS service and browses for peers; discovered servers appear in a top-bar dropdown next to the server name, opening in a new tab. New App Config settings: LAN discovery toggle (default on) and Advertised URL for reverse-proxied instances.

### Bug Fixes
- **Workloads drawer no longer scroll-chains to the background on iOS** — the drawer list is `overscroll-contain`, so flicking at its top/bottom edge stops there instead of scrolling the content behind it.
- **Removed the vestigial per-NIC VLAN column** from VM network interfaces — it was permanently disabled and never written (the backend rejected it); VLAN tagging is done via a VLAN-specific host bridge. Dropped from the UI, create flow, API schema, and domain-XML parse/build.
- **Host IP no longer shows the link-local DNS-forwarder address** — the Software section's IP skips the `169.254.0.0/16` range (which includes Wisp's own `169.254.53.53` mDNS forwarder) and reports the real network IP.
- **Peer discovery now picks up Advertised URL / name changes live** — browsing uses a persistent Avahi resolver per instance instead of a one-shot resolve, so a peer's settings change no longer shows stale until restart.
- **Server-switcher dropdown labels show the advertised hostname** (where the link goes) instead of the mDNS `.local` host.
- **Settings write-lock no longer poisoned by a failed update** — a validation error thrown mid-write previously left the mutex rejected, failing every later settings save until restart.

## 2026-07-06 (v1.3.0)

### New Features
- **Backend major dependency upgrades** — `@fastify/multipart` 10, `js-yaml` 5 (named `dump` import; v5 drops the default export), `undici` 8 (HTTP/2 by default), `pino-pretty` 13. Update check, SSRF-safe downloads, multipart uploads, and dev logging verified.
- **Frontend major dependency upgrades (part 1)** — React 19, react-router-dom 7, lucide-react 1 (removed GitHub brand icon replaced with `AtSign`), Vite 8 (Rolldown; vendor chunk migrated to `codeSplitting`), @vitejs/plugin-react 6. Tailwind 4 deferred to its own migration.
- **Tailwind CSS 4 migration** — CSS-first config (`@theme` in `index.css`, `tailwind.config.js` removed), first-party `@tailwindcss/vite` plugin (PostCSS + Autoprefixer dropped), v4 utility renames applied across 34 components. Rendering verified pixel-identical against the v3 baseline.

### Bug Fixes
- **Docs: removed stale `frontend/server.js` references** — the standalone frontend proxy no longer exists (backend serves the SPA directly); ARCHITECTURE.md tree and AUTH.md `trustProxy` rationale updated to match, and the frontend tree now lists `src/apps/` and `src/lib/`.

## 2026-07-05

### Bug Fixes
- **Dependency advisories cleared** — `npm audit fix` on backend + frontend lockfiles (undici, vite, react-router); `package.json` untouched.
- **`wisp-cni` privileged helper hardened** — validates its plugin-name argument and `realpath`-confines the resolved plugin under the CNI bin dir, closing a path-traversal-to-root-exec gap; matches the validation its sibling helpers already do.
- **CNI plugins verified against a repo-pinned SHA-256** (per-arch) before extraction, instead of trusting an unverified download.
- **Node.js installed from NodeSource's GPG-signed apt repo** instead of piping the setup script into root `bash`.
- **`push.sh` validates the remote path** before it is spliced into the remote SSH command.
- **JWT verification pins `alg` to HS256** — rejects `none`/asymmetric algorithms up front (defense-in-depth against alg-confusion).
- **Cloud-init seed ISO is now mode 0600** — it bakes in the password hash and the per-VM directory is group-readable.
- **Self-update downloads routed through the SSRF-safe fetch** — DNS-pinned, private/loopback IPs blocked, redirects re-validated.
- **Dependency refresh (in-range, lockfile-only)** — backend `fastify` 5.10, `fast-xml-parser` 5.9.3, `@grpc/proto-loader` 0.8.1; frontend `zustand`, `marked`, `postcss`, `autoprefixer`, `@tailwindcss/typography`. `package.json` ranges untouched; majors (React 19, Vite 8, Tailwind 4, react-router 7) deferred to their own migrations.

## 2026-05-28 (v1.2.4)

### Bug Fixes
- **Sidebar container icons no longer freeze on stale state after a transient containerd hiccup.** The list cache's containerd events subscription had no auto-restart on stream-level errors (`14 UNAVAILABLE: Connection dropped`); once it died, every subsequent `/tasks/*` and `/containers/*` event was silently dropped and the cache stayed deaf until backend restart, leaving icons stuck on whatever snapshot it last took (gray after a restart whose `/tasks/start` was missed; amber if the cache caught the brief `CREATED` window before `Tasks.Start`). Subscription now auto-reconnects with exponential backoff (1s → 30s cap) on stream `error`/`end`, refreshes the cache after each successful re-subscribe to catch up on missed events, and resets the backoff on full containerd reconnect.
- **Container network setup failures no longer produce silently-broken "running" containers.** `startExistingContainer` wrapped `setupNetwork` in a try/catch that logged a warning and continued — the task was then created with no netns, so logs flowed from the entrypoint but the service was unreachable and the UI showed the container as cleanly running. Network failures now tear down partial state (CNI DEL + netns + snapshot) and re-throw as `CONTAINER_NETWORK_SETUP_FAILED` (HTTP 503); the task is never created and the user sees the error in the container's overview banner.

## 2026-05-13 (v1.2.3)

### Bug Fixes
- **Idle SSE streams now survive long quiet periods.** Event-driven streams (vms, containers, host disks, host USB) could sit silent for hours between backend events; if the TCP connection died in that window (NAT timeout, server restart, network blip) the browser's `reader.read()` blocked forever and the next libvirt `DomainEvent` had nowhere to land — the workloads list could stay green after a guest `sudo poweroff`. Backend `setupSSE` now writes a `: keepalive` comment every 25s, and `createSSE` / `createJobSSE` arm a 60s read-watchdog per chunk that aborts and reconnects on timeout. The reader's catch block treats any abort-while-open as a dead connection so watchdog-triggered aborts actually retry instead of silently exiting.

### Refactor
- **Swapped `react-markdown` for `marked` + `dompurify`.** react-markdown's last release was March 2025 (14 months stale); marked and dompurify are both actively maintained. Removes 78 packages from `node_modules` and lightens the lazy `WispUpdateSection` chunk; GFM (tables, strikethrough, task lists) now renders in GitHub release notes. A module-level DOMPurify hook adds `target="_blank" rel="noopener noreferrer"` to every rendered `<a>` — replaces the per-component override and is safe because DOMPurify is used nowhere else in the app.
- **Backend `npm audit fix` — transitive bumps only.** `package.json` untouched; lockfile-only updates resolve 4 advisories (1 moderate, 3 high): `protobufjs` 7.5.5→7.5.8 and 8.0.1→8.2.1, `fast-xml-builder` 1.1.5→1.2.0, `fast-uri` 3.1.0→3.1.2.

## 2026-05-08 (v1.2.2)

### New Features
- **Clone now shows live progress.** Cloning a VM previously just spun the action button while it ran; the user had no idea what step was active or how long was left, especially on big disks. Clone is now a background job parallel to backup: `POST /api/vms/:name/clone` returns `{ jobId, title }` and pushes progress events over `GET /api/vms/clone-progress/:jobId` (steps: `disk`, `nvram`, `define`, `cloudinit`, `done`). The Clone dialog gains a progress view (per-file label + percent bar) with the same "Continue in background" / auto-dismiss-on-done UX as Backup, and the run shows up in the top-bar background-jobs panel.

### Bug Fixes
- **UEFI NVRAM file ops no longer EACCES; backup/restore stop silently dropping NVRAM state.** libvirt creates `<vmDir>/VARS.fd` as `libvirt-qemu:kvm` mode `600` — group membership in `kvm` doesn't grant read. Clone of a UEFI VM was failing with `EACCES`; backup and restore wrapped their copies in a try/catch that swallowed every error including `EACCES`, so backups silently shipped without NVRAM and restore template-filled boot order / Secure Boot keys. New `wisp-nvram` privileged helper (`copy <src> <dst>`) does `cp -p` then chowns to the deploy user; vmManager clone, backup, restore go through it. Helper validates basename `VARS.fd` and confines paths to `/var/lib/wisp/` or `/mnt/wisp/`. Restore distinguishes a legitimately absent NVRAM (BIOS-only VM, silent) from any other failure (loud).
- **Clone now carries cloud-init artifacts.** The clone path filtered to `disk.device === 'disk'`, so the sde CDROM where `cloud-init.iso` lives was skipped — the cloned XML still pointed at the source VM's `cloud-init.iso`, and `cloud-init.json` (Wisp metadata, not in domain XML) was never copied. Filter now copies any disk/CDROM whose `<source file>` lives inside the source VM directory (cloud-init.iso among them) and remaps the XML; shared library ISOs stay shared by reference. The clone route copies `cloud-init.json` sibling-to-sibling. Cloned VMs carry the same cloud-init instance-id so first-boot setup does not re-run; editing cloud-init in the UI for the clone changes the user-data hash and forces a re-run on next boot if needed.
- **Backup modal no longer flips back to its initial state after a successful backup.** A parent-level `useEffect` in `OverviewPanel` (and the container equivalent) was clearing `backupJobId` the moment the job hit `status: 'done'`, which blanked `progress` mid-modal and reverted the dialog to its initial Cancel/Start state. The cleanup is now gated on the modal being closed, so the user sees "Backup complete." until they dismiss (or the new auto-close timer fires). The modal also auto-closes ~1.2s after the `done` event so the success state is acknowledged without a redundant click; errors still hold the modal open.
- **One privileged helper failing no longer skips every helper after it.** `helper.sh` ran under `set -e`, so a transient `pkg_install` error (commonly: dpkg lock from unattended-upgrades, exit 100) aborted before the script + sudoers entry could be installed; that cascaded into `install-helpers.sh` (also `set -e`) abandoning every subsequent block. `pkg_install` is now best-effort (the package is usually preinstalled by `packages.sh` anyway), per-helper failures are tracked, the script keeps going, and a final banner lists what failed and how to retry. Surfaces the same failure to `setup-server.sh`'s step tracker via a non-zero exit so it's not silent at any layer.

### Refactor
- **VM backups land under `vms/` subdir, symmetric with `containers/`.** New backups go to `<dest>/vms/<vmName>/<timestamp>/` so VM and container namespaces are siblings under a backup root. Legacy backups at `<dest>/<vmName>/<timestamp>/` remain listable, restorable, and deletable — the scanner walks both layouts and dedupes; a new `resolveVmBackupDir(root, name, ts)` helper picks the right path. Nothing is moved on disk; an in-flight backup at the old layout is impossible because creates always use `vms/` now. Pure server-internal change — possible only because the previous commit removed `path` from the API surface.
- **Backup API stops leaking server filesystem paths.** `GET /api/backups` and `GET /api/container-backups` no longer return a `path` field; backups are now identified by the tuple `(destinationId, vmName/name, timestamp)`. Restore/delete bodies switch from `{ backupPath }` to `{ destinationId, vmName/name, timestamp[, newVmName/newName] }`. The route layer resolves `destinationId` ('local' or the configured `backupMountId`) to an absolute root, validates `vmName` and `timestamp` against a strict character class, and constructs the path server-side — no path traversal possible from the API. Frontend `api/backups.js` callers take the row object as `target`. The on-disk layout becomes a private server-side detail.

## 2026-05-05 (v1.2.1)

### Bug Fixes
- **Container `/etc/resolv.conf` choice no longer races a missing stub IP** — `resolveContainerResolvConf` and the post-CNI route install now decide by bridge name (`isVlanLikeBridgeName`) instead of probing the bridge's current addresses. The wisp DNS stub IP is asserted on every wisp start, so probing during a restart window could bake the wrong resolv.conf into the container's run; deciding by name removes the race. VLAN sub-bridges still fall through to host resolvers — Linux bridges don't route, so the stub is unreachable from a sub-bridge segment.
- **ISO attach, change, and eject now hot-plug on running VMs** — the backend already used `flags = isRunning ? 3 : 2` (LIVE+CONFIG vs CONFIG-only); the only blocker was a frontend gate hiding **+ CD-ROM** behind `isStopped`. Removed. CDROM rows also get a new **Change ISO** action that opens the library to swap media in one click.
- **Cloud-init edits now land on next boot, and qemu-guest-agent comes up reliably on first boot.** Four composing fixes in `lib/cloudInit.js`: instance-id derives from `sha256(user-data)[:12]` instead of constant `vmName` so edits aren't silently skipped by cloud-init's `once-per-instance` keying; `runcmd: systemctl enable --now qemu-guest-agent` runs after package install (the unit's `BindsTo=` virtio-port device window closes before mid-boot install completes, leaving the unit disabled); top-level `chpasswd` emitted alongside `users[].passwd` so password edits actually apply (`cc_users_groups` skips existing users); existing `cloud-init.iso` is unlinked before regen so libvirt's `dynamic_ownership` chown doesn't EACCES the truncate.
- **VM stats invalidate the guest-agent probe cache on `AgentEvent`** — the 30 s TTL on `InterfaceAddresses`/`GetHostname` previously kept the UI stuck on "disconnected" for up to 30 s after qemu-ga actually came online mid-boot. `vmManagerStats` now subscribes to `subscribeAgentEvent` and drops the cache on connect/disconnect; the next 5 s SSE tick re-probes fresh. TTL still earns its keep for DHCP renewals and in-guest hostnamectl changes (no event for those).
- **OS-update: concurrent apt calls coalesce, package list cached, external lock surfaced as 409.** Concurrent check/list now share a single in-flight `wisp-os-update` subprocess instead of failing one. Lock contention from `unattended-upgrades` (helper exit 75) surfaces as a soft "another op is running" warn rather than a red error. Hourly background check switched to the list op so the package cache is primed and "View packages" opens instantly.

### Refactor
- **Manager directory layout: `lib/{linux,darwin}/{vm,container}Manager` → `lib/{vm,container}Manager/{linux,darwin}`.** Pure rename, matches the layout of every other named module under `lib/` (`mdns/`, `networking/`, `storage/`, `host/`). `lib/vmManager.js` → `lib/vmManager/index.js`; `lib/containerManager.js` → `lib/containerManager/index.js`; `lib/vmManagerShared.js` → `lib/vmManager/vmManagerShared.js` (private to vmManager). The empty `lib/linux/` and `lib/darwin/` directories are gone. All call sites — backend boot, routes, manager-internal imports, doc references — updated in the same commit. Step 3 (final) of the managers-events-and-layout campaign.
- **Container mDNS event-driven via containerManager; managers carry zero `registerAddress` calls.** New `containerManager.subscribeContainerNetworkChange((name, snapshot) => ...)` — snapshot is `{ state, ip }` while running on a bridge, `null` otherwise — fires only on change. Linux-internal `containerManagerNetworkEvents.js` subscribes to the existing list-cache change events and runs a 60s netns probe; on IP diff it **persists the new IP into `container.json` before firing the event** (containerManager owns the durable record, fixes inverted ownership where the reconciler used to write a file owned by the manager). All seven prior manager → mdns A-record calls removed: `containerManagerList` refresh-on-read, `containerManagerConfig` localDns toggle, `containerManagerCreate` create + rollback, `containerManagerLifecycle` stop + kill, `containerManagerRename` cleanup. SRV/TXT service registration stays in containerManager. `containerMdnsReconciler.js` rewritten to subscribe-only (no own polling, no own writes). `routes/containers.js` calls `publishContainer` / `unpublishContainer` for metadata flips (localDns toggle, rename, pre-delete). Boot-time mDNS warm-up loop in `backend/src/index.js` deleted — replay-on-subscribe in both event surfaces handles it. Replay-on-subscribe also added to `subscribeVMNetworkChange` (new handlers fire once per current snapshot before subscribe returns). Step 2 of the managers-events-and-layout campaign.
- **VM mDNS publisher → reconciler, event-driven via vmManager.** New `vmManager.subscribeVMNetworkChange((name, snapshot) => ...)` on the public facade — snapshot is `{ stateCode, ip, hostname }` while running, `null` when stopped — fires only on actual change. Linux-internal `vmManagerNetwork.js` wires `DomainEvent` + `AgentEvent` + a 60s safety probe and auto-attaches per-domain agent listeners. `lib/vmMdnsPublisher.js` (and its `linux/`/`darwin/` impls) replaced by a single flat `lib/vmMdnsReconciler.js` that imports only the public vmManager + mdns facades — same shape as `containerMdnsReconciler.js`. Reconciler periodic cadence aligned at 60s for VMs and containers. `getGuestNetwork` exposed on the facade so glue can read current network state without touching libvirt internals.
- **`lib/downloads/` carved out** — `downloadFromUrl.js`, `downloadUtils.js`, `downloadArchCloud.js`, `downloadHaos.js`, `downloadUbuntuCloud.js`, and `fileTypes.js` move under `lib/downloads/` with a single `index.js` facade. Sole consumer (`routes/library.js`) imports through the facade. Step 6 commit 3 of the modules-boundaries refactor campaign.
- **`lib/jobs/` carved out** — `jobStore.js`, the five per-area job stores (`backupJobStore`, `containerJobStore`, `createJobStore`, `downloadJobStore`, `imageUpdateJobStore`), `listBackgroundJobs.js`, `backgroundJobKinds.js`, and `backgroundJobTitles.js` move under `lib/jobs/` with a single `index.js` facade. Routes import the namespace stores (`createJobStore`, `backupJobStore`, `downloadJobStore`) and the named exports through the facade. Step 6 commit 2 of the modules-boundaries refactor campaign.
- **Strict-managers boundary — vmManager + containerManager carry zero Wisp-glue imports.** Five edges broken in step 6 of the modules-boundaries campaign: (A1) `createAppError` inlined into `vmError`/`containerError` factories, dropping the `routeErrors.js` import from `vmManagerShared.js`, `containerManagerConnection.js`, darwin facade; (A2) validators vendored as `vmManagerValidation.js` + `containerValidation.js` (routes still use `lib/validation.js` unchanged); (A3) `vmManagerCloudInit.js` deleted from the manager tree — orchestration merged into `lib/cloudInit.js` (Wisp glue), and `vmManager.attachISO`/`ejectISO` generalized with `{ createIfMissing }`/`{ removeSlot }` opts so cloud-init's slot-create / slot-remove paths ride the public ISO primitives; create-time cloud-init build + rollback moved from `vmManagerCreate.js` to `routes/vms.js` POST handler; (A4) `publishVm`/`unpublishVm` calls moved from `vmManagerConfig.js` to `routes/vms.js` PATCH (publisher already subscribes to DomainEvent for everything else — the imperative call only existed because metadata-only changes don't fire one); (A5) `renameWorkloadAssignment` moved from `containerManagerRename.js` to `routes/containers.js` PATCH. New rule documented in `docs/WISP-RULES.md` § Architecture and pinned in root `CLAUDE.md`: future changes to vmManager / containerManager are appropriate only for **generic libvirt/containerd functionality**; Wisp-specific orchestration goes in routes or app-glue. Other carved modules (`host/`, `networking/`, `mdns/`, `storage/`) remain looser. Step 6 of the modules-boundaries refactor campaign.
- **Manager configure() (push model)** — `vmManager.configure({ vmsPath })` and `containerManager.configure({ containersPath, resolveMount })` are called at boot; both managers now carry zero Wisp-glue policy imports (no more `paths.js`/`config.js`/`settings.js`/`atomicJson.js` reach-arounds). `assertPathInsideAllowedRoots` and library-relative path resolution stay in Wisp glue (`lib/paths.js`); routes (`POST /vms`, `/disks`, `/cdrom/:slot`) validate before handing absolute paths to vmManager. ContainerManager vendors its own copy of `atomicJson.js` and now stores `oci-image-meta.json` at `<containersPath>/.oci-image-meta.json` (was beside `wisp-config.json`). `getRawMounts()` array-passing replaced with sync per-id `resolveMount(id)` lookups across `validateAndNormalizeMounts`/`resolveMountHostPath`/`assertBindSourcesReady`/`buildOCISpec`. Step 5 of the modules-boundaries refactor campaign.

## 2026-05-03

### Bug Fixes
- **Container `.local` resolution broke after creating/deleting a managed VLAN bridge** — `wisp-bridge` runs `netplan apply` which re-renders bridges from declared YAML, dropping the runtime-only `169.254.53.53/32` from br0. Containers' DNS queries to the in-process forwarder then black-holed. Fix: re-assert the stub IP from `wisp-bridge`'s `apply_netplan()` after every `netplan apply`. (Initial attempt declared the stub in netplan YAML alongside `dhcp4: true` — that triggered a systemd-networkd reconcile loop on Ubuntu that flapped the LAN address and broke mDNS host publishing entirely; reverted. See `docs/plans/setup-refactor.md` for the full lesson.) Pre-existing fragility, surfaced while testing the modules-boundaries step 1 refactor.

### Refactor
- **Networking module carved out of the flat `lib/` surface** — new `lib/networking/` (facade, `bridgeNaming`, plus `linux/{hostBridges,managedBridges}` and `darwin/` stubs). Removes the only true `containerManager` → `vmManager` cross-import (`getDefaultContainerParentBridge`); `listHostBridges` and `getDefaultBridge` follow as cohesive siblings. Step 1 of the modules-boundaries refactor campaign.
- **mDNS module carved out** — new `lib/mdns/` (facade `index.js`, platform-agnostic `hostname.js` + `serviceTypes.js`, `linux/{avahi,forwarder}.js`, `darwin/avahi.js`). Replaces the flat `mdnsManager.js`/`mdnsHostname.js`/`linux/mdnsForwarder.js`/`linux/mdnsServiceTypes.js` constellation with one named module + one facade. `vmMdnsPublisher` and `containerMdnsReconciler` stay at `lib/` top-level as Wisp app-level glue (codified in `WISP-RULES.md` § Architecture: glue between extractable modules is intentionally outside both modules to keep them independently reusable). Step 2 of the modules-boundaries refactor campaign.
- **Storage module carved out** — new `lib/storage/` (facade `index.js`, cross-platform `diskOps.js`, `linux/{diskMonitor,diskMount,smbMount,smart}.js`, `darwin/{diskMonitor,diskMount,smbMount,smart}.js`). Replaces the flat `diskOps.js`/`smbMount.js`/`diskMount.js`/`diskMonitor.js` facades plus their `linux/host/` impls and `linux/host/diskSmart.js`. SMART summaries lifted into storage (was at `linux/host/`); `hostHardware.js` becomes a consumer of `storage.readAllDiskSmartSummaries` instead of importing `diskSmart` as a sibling. `mountsAutoMount.js` (the boot reconcile + hotplug glue) stays at `lib/` top-level as Wisp app-level glue. Step 3 of the modules-boundaries refactor campaign.
- **Host introspection module carved out** — new `lib/host/` (facade `index.js`, `linux/{hostHardware,hostGpus,hostPower,usbMonitor,procStats,rebootRequired,osUpdates,smart,pciIds}.js`, `darwin/` parallels including `systemProfiler{Hardware,Software}.js`). Replaces the seven flat top-level facades (`hostHardware.js`, `hostGpus.js`, `hostPower.js`, `usbMonitor.js`, `procStats.js`, `rebootRequired.js`, `aptUpdates.js` — the last renamed to drop the `apt`-ism since impls are already platform-neutral `osUpdates.js`) plus their `linux/host/` and `darwin/host/` impls. `pciIds.js` moves into the module as an internal helper. SMART (`readDiskSmartSummary`/`readAllDiskSmartSummaries`) moves from `storage/` to `host/` — sole consumer is `hostHardware.js`, and neither manager will ever need it (revises step 3's placement). `linuxProcUptime.js` moves into `linux/containerManager/procUptime.js` since containerManager is its sole consumer; resolves the only manager→host deep import. Step 4 of the modules-boundaries refactor campaign.
- **Dropped `vmManager.listHostUSBDevices()` relay** — the function was a one-line pass-through to `host.getDevices()`, exported from both Linux and macOS vmManager facets. The only consumer (`GET /api/host/usb`) now calls the host facade directly. Eliminates vmManager → host coupling entirely; the only manager → host import left is `containerManager/apps/jellyfin.js` calling `listHostGpus()` (real GPU-passthrough policy, not a relay).
- **containerApps carved out of containerManager** — new cross-platform `lib/containerApps/` (registry, four app modules, `createAppContainer`/`applyAppConfig`/`eject` glue + `maskAppSecrets`). containerManager loses ~160 lines of app-aware code from create + config update; gains a generic opaque `metadata` field on `container.json` plus pass-through handling for `services`/`runAsRoot`/`env`/`mounts`/`devices` at create. App identity now lives at `container.json.metadata.app` (string id) + `metadata.appConfig` (object) — manager never introspects either. App orchestration (validate → derive → call manager primitives → write mount file contents → live-reload-or-pendingRestart) lives entirely in `containerApps`, which is a peer consumer of `containerManager` (same shape as routes). UI reads from `config.metadata?.app` / `config.metadata?.appConfig`. Pre-refactor app containers will surface as generic containers after upgrade — feature-building mode, recreate to restore app UI. Step 4b of the modules-boundaries refactor campaign.

## 2026-05-03 (v1.2.0)

### New Features
- **Container backup + restore** — single `data.tar.gz` of the container directory plus a `manifest.json` sidecar under `<dest>/containers/<name>/<ts>/`. Restore extracts under a new name, rewrites `container.json` with a fresh MAC, re-pulls the image if missing, and recreates the containerd record (snapshot re-prepares on first start; rootfs is ephemeral by design). New `POST /api/containers/:name/backup` + progress SSE, plus `/api/container-backups` (list/restore/delete) parallel to `/api/backups`. `BackupModal` moves to `shared/` and is reused for VMs and containers via a `subjectLabel` prop.
- **Container rename** — stopped containers can be renamed by editing the Name field in General. `PATCH /api/containers/:name` runs `renameContainer` first (Containers.Delete+Create, `fs.rename`, snapshot drop, section assignment move, mDNS/netns cleanup), then applies the rest of the patch under the new name.
- **Host Software: OS package list + restart-now** — Wisp and OS update cards share a single `UpdateCard` shell (Check/Update buttons, count badge, unified status row, "Checked hourly" footer) and a single `UpdateDetailsModal`. OS card adds "View packages" (new `wisp-os-update list` action + `GET /api/host/updates/packages`) and a "Restart now" button on the reboot-required banner that opens the existing host Restart dialog.

### Bug Fixes
- **CNI default route detection in setup** — `cni.sh` ran immediately after `bridge.sh`, but `netplan apply` only swaps the default route to br0 *after* DHCP. Detection failed and the script bailed before writing the conflist + `cni-dhcp.service`, so fresh installs silently shipped without DHCP IPAM and containers came up with no IP. Now polls up to 30s for the default route to land on a Linux bridge.
- **VM list cache stale on mutate** — refresh directly on `createVM` / `cloneVM` / `deleteVM` (mirrors containerManager). The libvirt `DomainEvent` listener stays as a secondary trigger but was dropping `DEFINED` often enough that newly created VMs stayed out of the LeftBar until manual page refresh.
- **VM guest IP skipped real DHCP address** — guest agent's interface list could surface a 169.254.x.x (e.g. Wisp's own mDNS stub on br0 when Wisp is installed inside the VM) before the real DHCP address. Skip `169.254/16` for IPv4 and `fe80::/10` for IPv6 when picking `guestIp`.
- **Software-tab badge: inline + folded** — moved from absolute corner to inline-right of the label (matches the Host row in the sidebar) and folded reboot-required into the same dot. Tooltip joins all active reasons (Wisp update / N OS packages / Reboot required).

### Refactor
- **Shared modal primitives** — `Modal` / `AlertDialog` so backdrop, escape, and styling stop drifting per call site. Replaces native `alert` / `confirm` in section sidebar flows. Row Save buttons now use a primary variant so the commit affordance reads at a glance like the header add buttons.
- **Dropped unused `sectionId` decoration from list APIs** — `/api/vms`, `/api/containers`, and both list SSE streams. The LeftPanel never read it (it always bucketed from `sectionsStore`); the misleading "overlay" comment that implied optimistic UI is rewritten to reflect reality.
- **Single-commit releases** — `scripts/release.sh` now accepts `CHANGELOG.md` as the only dirty file in the working tree and folds it into the `release: vX.Y.Z` commit alongside the version bumps + retitling. No more separate "update CHANGELOG" commit.

### Docs
- **`CLAUDE.md`: self-update mechanism wired into project rules** — `UPDATES.md` added to the Docs and Spec Sync table; new Deployability bullet enumerating the `wisp-updater` contract (rsync excludes, helper registration, `wisp.service` re-templating, on-disk shape compatibility, release tarball contents) so future sessions consider it when changing install layout, persisted state, or privileged helpers.

## 2026-05-01 (v1.1.0)

### Breaking Changes
- **Frontend Node server merged into the backend.** Wisp now runs as a single systemd unit (`wisp.service`) on a single port (`WISP_PORT`, default 8080). The separate `wisp-frontend.service` and the `WISP_BACKEND_PORT` / `WISP_FRONTEND_PORT` env vars are gone. **Upgrades from 1.0.x are not handled by the in-app updater — manual reinstall is required.**

  On each existing host:
  ```bash
  # 1. Stop and remove the old units
  sudo systemctl stop wisp-backend wisp-frontend
  sudo systemctl disable wisp-backend wisp-frontend
  sudo rm /etc/systemd/system/wisp-backend.service /etc/systemd/system/wisp-frontend.service
  sudo systemctl daemon-reload

  # 2. Update runtime.env if present — replace WISP_BACKEND_PORT and
  #    WISP_FRONTEND_PORT with a single WISP_PORT=8080 (or delete the file
  #    to fall back to defaults).
  sudo -u <deploy-user> nano /opt/wisp/config/runtime.env

  # 3. Reinstall from the v1.1.0 release tarball (or via push.sh)
  ./scripts/install.sh /opt/wisp --restart-svc
  ```
  After reinstall: `systemctl status wisp` should be active; nothing listens on the old backend port.

### Refactor
- **Single Node process serves both API and SPA.** Backend gains `@fastify/static` (serves `frontend/dist` + `/vendor/` for noVNC), CSP/security headers (`onSend` hook), and a SPA fallback (`setNotFoundHandler` returns `index.html` for non-`/api` / non-`/ws` paths so client-side routing survives deep-link refresh). Auth hook bypasses non-API/WS paths so the bundle and login page load without a session. The `frontend/server.js` reverse-proxy + http-proxy + 503-when-backend-down shim is gone — same machine, no loopback hop, one event loop, one log stream.
- **Release tarball trimmed.** `frontend/` ships only `dist/` + `public/` (the static-serve payload); no `package.json`, lockfile, or runtime code. `wisp-updater` no longer runs `npm ci` in `frontend/`.
- **`wispctl` collapsed to single-unit:** `local logs` and `svc logs` no longer take a `[backend|frontend|all]` argument; `local start/stop/status` operate on one process; `svc install/uninstall/start/stop/restart` operate on `wisp.service`.

## 2026-05-01 (v1.0.12)

### Refactor
- **Frontend bundle: split `node_modules` into a `vendor` chunk + lazy-load `WispUpdateSection`** — main bundle dropped from 578 kB to 258 kB (gzip 161 → 62 kB) and the chunk-size-warning noise is gone. Heavy lazy-only deps (`react-markdown` for release notes, `@xterm/*` for the console) deliberately stay out of `vendor` so they only ship when the user opens that view; `vendor` (react + router + zustand + lucide-react ≈ 200 kB) caches across most releases.

## 2026-05-01 (v1.0.11)

### Refactor
- **Self-update: own systemd unit (`wisp-updater.service`)** — stop trying to make a process that's about to die orchestrate its own replacement. The applier is now a `Type=oneshot` unit triggered by the backend via `sudo -n systemctl start --no-block wisp-updater.service`. Lives in its own cgroup, with its own journald-attached stdio — when it stops `wisp-backend.service` as its first real step, nothing connecting the two breaks. Sidesteps every failure mode the v1.0.6→v1.0.10 series chased (cgroup teardown, scope slice, SIGPIPE, `exec >/dev/null`, mysterious post-stop hang).
- **Hand-off contract:** backend writes the staging path to `/var/lib/wisp/updates/target` (atomic via `rename(2)`); the unit's `WISP_INSTALL_DIR` env (templated at install time) provides the install dir — staging path is validated to start with `/var/lib/wisp/updates/staging-`.
- **Sudoers:** `<deploy-user> ALL=(root) NOPASSWD: /usr/bin/systemctl start --no-block wisp-updater.service` (argv exact-match). Same blast radius as the previous `wisp-update <staging> <install>` rule but tighter: install dir is hardcoded at install time, deploy user can no longer point an update at an arbitrary path.
- **Code shrinkage:** dropped the `systemd-run --scope --slice=system.slice` re-exec block, the `trap '' PIPE`, the `exec >/dev/null 2>&1` after stop-services, the `systemd-cat`-mirroring `log()`/`logerr()` helpers, the `WISP_UPDATE_DETACHED` re-entry, the cgroup-self-detect log line, and Node's `detached: true / unref / stdio: 'ignore'` spawn. `applyUpdate()` is ~15 lines.
- **Renames:** `backend/scripts/wisp-update` → `backend/scripts/wisp-updater`; `/usr/local/bin/wisp-update` → `/usr/local/bin/wisp-updater`. `install-helpers.sh` removes the obsolete files on next run.
- **Migration note for existing v1.0.10 installs:** the v1.0.10 in-app updater is the broken one, so it cannot bootstrap v1.0.11. Refresh helpers manually first — `./scripts/wispctl.sh helpers` from a checked-out repo, or `./scripts/push.sh user@server /opt/wisp` — to land the new unit + sudoers + script. Subsequent self-updates work normally.

### Bug Fixes
- **`push.sh` was shipping a partial install tree** — `package.sh` zipped only `frontend/`, `backend/`, `scripts/`, `systemd/`, `config/*.example`, and `copy.sh` only copied that same set, so root `package.json` (and `CHANGELOG.md`, `LICENSE`, `README.md`, `CLAUDE.md`, `docs/`) never landed on the target. The user-visible symptom: `wispUpdate.js`'s `getCurrentVersion()` reads `<install>/package.json` first; missing it, the install silently misreported its version from `backend/package.json`. Aligned both with the GitHub release tarball — push.sh now installs the same file set that self-update lays down.
- **README Installation:** swapped the "clone the repo" path for the recommended user flow — grab the latest release tarball (prebuilt `frontend/dist/` shipped, no Node build on the install host), extract, run `./scripts/install.sh /opt/wisp --restart-svc`. The clone path is documented separately as the dev workflow.

## 2026-05-01 (v1.0.10)

### Refactor
- **Self-update: detach the helper, drop SSE, poll for completion** — five sequential fixes (cgroup detach, slice pinning, SIGPIPE trap, stdio-to-/dev/null, atomic-rename of running script) landed correctly but in-app installs still hung in some unidentified corner of the bash↔sudo↔scope process tree (manual invocation worked since v1.0.8). Switched architecture: backend spawns the helper with `detached: true, stdio: 'ignore'` and returns 202 immediately; UI polls `GET /api/host wispVersion` every 5 s until it matches the target, then reloads. After 12 failed polls (1 min) it surfaces "may be slow"; after 60 polls (5 min) it tells the user to check `sudo journalctl -t wisp-update`. Removed `wispUpdateJobStore`, the WISP_UPDATE job kind, the `/api/updates/progress/:jobId` SSE route, and all stdout parsing on the backend. Helper itself keeps all its hardening — useful for direct-from-terminal operator runs

## 2026-05-01 (v1.0.9)

### Bug Fixes
- **Release tarball missed `frontend/loadRuntimeEnv.js`**: workflow used a selective allowlist that listed only server.js + package.json; the runtime sibling import was silently omitted. Frontend service crash-looped with `ERR_MODULE_NOT_FOUND` after self-update. Switched workflow to exclusion-based rsync (mirrors backend) so any new runtime file at `frontend/` root is auto-included
- **Self-update: SIGPIPE killed the helper one step after backend died** — `systemctl stop wisp-backend` (run by the helper) closed the read-ends of the helper's stdio pipes, so the next `printf` SIGPIPE'd bash. EXIT trap fired but rollback's stderr write SIGPIPE'd too — services stayed dead. Trap PIPE up front and `exec >/dev/null 2>&1` after stop-services; journald via `systemd-cat` is now the only output channel past that point
- **Self-update: install-helpers.sh corrupted the running wisp-update file** — `cp src dst` rewrites dst in place under any currently-running process. install-helpers loops over every `wisp-*` helper and re-installs it, including wisp-update — and that wisp-update *was* the script we were running. Bash reads scripts line-by-line; the in-place overwrite caused a silent non-zero exit a few lines later with no `fail` message. `helper.sh` now writes to a temp file then `mv -f` (rename(2) — old inode stays open for running processes, new invocations pick up the new file)

## 2026-05-01 (v1.0.8)

### Bug Fixes
- **Self-update helper STILL killed by parent stop in v1.0.7**: re-exec into `systemd-run --scope` worked but the new scope was placed under `wisp-backend.service`'s cgroup tree by default, so `KillMode=control-group` on the parent stop tore it down anyway. Pinned the scope to `system.slice` (sibling of `wisp-backend.service`) so the parent stop can't reach it. Also mirrored every step:* to journald via `systemd-cat` and logged the actual cgroup the helper landed in, so post-mortems are no longer two opaque "Started/Deactivated" lines. v1.0.7 → v1.0.8 self-update on existing installs needs `/usr/local/bin/wisp-update` refreshed manually first (`wispctl helpers` or `push.sh`); the v1.0.7 helper is the still-broken one

## 2026-05-01 (v1.0.7)

### New Features
- **Sidebar Host-row dot now also lights for Wisp updates**, not only OS package updates. Same amber dot, single tooltip that names whichever signal(s) are firing
- **Release notes render as Markdown** in Wisp Update via `react-markdown` + `@tailwindcss/typography`; long notes still scroll inside the section
- Release workflow bumped to `actions/checkout@v6` + `actions/setup-node@v6` to drop the Node-20 deprecation warnings

### Bug Fixes
- **Self-update helper killed before it could snapshot**: `wisp-update` ran inside `wisp-backend.service`'s cgroup, so its first real step (`systemctl stop wisp-backend`) SIGTERM'd itself via systemd's default `KillMode=control-group`. Helper now re-execs inside a transient `systemd-run --scope` so PID 1 owns it and the stop step no longer affects it. v1.0.6 → any-newer self-update on existing installs requires manually refreshing `/usr/local/bin/wisp-update` first (`wispctl helpers` or a fresh `push.sh`)

## 2026-05-01 (v1.0.6)

### New Features
- **Self-update from GitHub Releases** — Host → Software → **Wisp Update** section: hourly check + manual button + Install button that downloads, verifies (SHA256), atomic-swaps via the new privileged `wisp-update` helper, and restarts services. The Software-tab dot also lights up for Wisp updates. Releases are produced by `.github/workflows/release.yml` on `v*` tag push (prebuilt frontend in the tarball) and tagged via `scripts/release.sh <version>`. One-deep rollback in `<install>.prev/`. Override repo with `WISP_UPDATE_REPO=` for forks. New `/api/updates/{status,check,install,progress/:jobId}` routes; `wispUpdate` field added to host stats SSE. See `docs/spec/UPDATES.md`

### Bug Fixes
- **Ubuntu 26.04 install — `qemu-kvm` package no longer exists**: replaced with `qemu-system-x86` in `packages.sh`. The transitional `qemu-kvm` was dropped in 24.04; on 26.04 the missing package made the entire apt batch fail atomically, cascading into the libvirt/groups/dirs/libvirtd failures
- **Ubuntu 22.04+ setup hang on package install**: `needrestart` silently popped an interactive service-restart menu after the libvirt install even with `apt-get -y -qq`. Suppressed via `NEEDRESTART_MODE=a` + `NEEDRESTART_SUSPEND=1` + `DEBIAN_FRONTEND=noninteractive` exports at the top of `packages.sh`
- **`sudo -E` rejected by Ubuntu 26.04 sudo**: `install.sh` used it only to smuggle `WISP_SKIP_BRIDGE=1`; replaced with a `--skip-bridge` CLI flag on `setup-server.sh`
- **libvirt modular-daemon support**: `libvirt.sh` now socket-activates `virtqemud` + `virtnetworkd` + `virtstoraged` + `virtproxyd` + sidecars on distros that ship modular daemons (Fedora 35+, recent Arch). Ubuntu 26.04 still packages libvirt monolithically so the existing `libvirtd.service` path is preserved. `wisp-backend.service` `After=` now lists both unit names
- **Login redirected back to /login on LAN-HTTP installs**: the cookie's `Secure` flag was hardcoded to `NODE_ENV !== 'development'`, but browsers silently drop `Secure` cookies received over plain HTTP for non-`localhost` origins — login returned 200 + `Set-Cookie`, the cookie never persisted, the next API call 401'd, the SPA bounced to /login. Now derived from `request.protocol` with `trustProxy: ['127.0.0.1', '::1']` on backend + frontend, and the frontend proxy injects `X-Forwarded-Proto`/`X-Forwarded-Host`/`X-Forwarded-For` on the `/api` hop. HTTP-on-LAN works; an HTTPS-terminating reverse proxy in front still triggers `Secure` correctly via the forwarded scheme

## 2026-05-01 (v1.0.5)

### New Features
- **Sidebar sections** — group VMs and containers in the left panel under user-defined sections. Synthetic Main section holds unassigned workloads; new workloads default to Main. Persisted in `wisp-config.json` (`sections[]` + `assignments` map). New `/api/sections` routes (GET/POST/PATCH/DELETE/PUT assign); `sectionId` added to VM and container list payloads (REST + SSE)
- **Organize mode** — single full-width toggle at the bottom of the sidebar that swaps each workload's start/stop actions for a Move-to-section picker, suppresses row click navigation, and enables drag-and-drop of rows onto whole section blocks. Section headers gain inline up/down reorder, rename, and delete affordances while organizing (Main stays pinned to the top). A dashed **Create Section** ghost zone at the bottom of the list and a **+ New section…** entry in the move-to picker both mint a new section by routing through the same `createAndAssign` flow (default-named, auto-rename input opens). New `POST /api/sections/reorder` endpoint takes a full-list permutation
- **Sign out moved to the top bar** as an icon-only button to the right of the background-jobs indicator
- **Background-jobs indicator now always visible** in the top bar — dimmed and non-interactive when no jobs exist, badge + dropdown otherwise

## 2026-04-30

### New Features
- **Container GPU passthrough** — generic `devices: [{ type, device }]` field on `container.json` exposes a host character device into the container. v1 supports Intel + AMD DRM render nodes (`/dev/dri/renderD<N>`); NVIDIA needs CDI and is not implemented. OCI spec emits `linux.devices`, the matching cgroup v2 allow rule, and pushes the host `render` GID onto `process.user.additionalGids` so the in-container process can open the `0660 root:render` node. The host kernel driver still owns the device — this is not VFIO-style PCI passthrough; multiple containers and the host share the GPU concurrently
- New `GET /api/host/gpus` enumerates supported render nodes via sysfs (vendor, PCI slot, model); NVIDIA filtered at the source so users can't pick an unsupported GPU. macOS stub returns `[]`
- New **Devices** section in Container Overview — vendor-labelled picker; icon-only confirm/cancel matching the Mounts pattern; "device not present on host" warning when the configured node disappears (e.g. driver pull, hardware change). Restart required on every change
- Pre-start hard-fail: `CONTAINER_DEVICE_MISSING` (503) when the configured device path is absent or not a chardev — symmetric to `assertBindSourcesReady` for Storage mounts. Avoids silently disabling acceleration for users who configured an app to use it
- App modules opt into device passthrough by returning `derived.devices` from `generateDerivedConfig` (same plumbing as `derived.env` / `derived.mounts`); generic Devices section and app-driven devices share one config path
- **Jellyfin container app** — wraps `jellyfin/jellyfin:latest` with managed `/config` + `/cache` Local mounts, optional Storage-backed `/media` library (any wisp Storage source + sub-path), and a Hardware acceleration toggle that auto-picks the first available host GPU. Runs as the wisp deploy user (no `runAsRoot`) — Local mount auto-ownership and the new render-group `additionalGids` cover the cases that traditionally drove people to root with raw Docker. `_http._tcp` mDNS service seeded at create so `<name>.local` is discoverable out of the box. User still enables hardware acceleration inside Jellyfin's Dashboard → Playback after first start

### Bug Fixes
- Container stats SSE: containerd returns `Tasks.Metrics` as a binary-proto `google.protobuf.Any`; `unpackAny` only handled JSON, so decoding silently failed and the status bar always read 0%. Register the cgroup v1 / v2 `Metrics` proto types and dispatch in `unpackAny` on `type_url`, with JSON as a fallback for non-proto Anys
- VM console **Paste** button: QEMU's built-in VNC has no clipboard bridge to the guest, so the standard cut-text path (`clipboardPasteFrom`) silently went nowhere. Replaced with keystroke synthesis via `rfb.sendKey` — works in any guest. US keyboard / ASCII; uppercase and shifted symbols wrapped in Shift_L; `\n`/`\r` → Enter, `\t` → Tab
- Host stats SSE no longer hammers libvirt: `getRunningVMAllocations()` was issuing one `GetXMLDesc` per running domain every 3 s just to re-read static vCPU/memory config, driving constant `libvirt-dbus` CPU that scaled with VM count whenever the web UI was open. Aggregated from the existing event-driven `vmListCache` instead — zero DBus traffic per tick; the cache still refreshes on every libvirt `DomainEvent`
- Per-VM stats SSE (`/api/vms/:name/stats`) dropped its per-tick `GetXMLDesc(0)`: the only fields it pulled from the parsed XML — vCPU count, guest-agent presence, localDns — are static and now come from `vmListCache` via new `getCachedVcpus`/`getCachedGuestAgent` helpers (`localDns` was already cached). `guestAgent: boolean` added to the cached entry shape
- Per-VM stats SSE: per-domain proxy cache (`connectionState.domainProxyCache`) so `getDomainObjAndIface` no longer triggers a DBus `Introspect` round-trip on every tick — libvirtd was regenerating the domain interface XML for every getProxyObject call. Cache invalidated on bus disconnect and on `VIR_DOMAIN_EVENT_UNDEFINED` so redefined domains get a fresh proxy
- Per-VM stats SSE: fast-path for non-running VMs via new `getCachedStateCode(name)` — the handler now returns the stopped payload with **zero DBus calls** when the cached state is shutoff/crashed/etc., so opening a stopped VM's page no longer drives any libvirt traffic. The cache is refreshed on every `DomainEvent`, so the moment the VM starts the next tick takes the live path
- Per-VM stats SSE: dropped `DomainLookupByName` and `GetState` from the running-VM hot path. The domain path is now captured during cache population (added `domainPath` to the cached entry shape, exposed via `getCachedDomainPath(name)`); state is read from the existing `getCachedStateCode(name)` (kept current by `DomainEvent`). On a running VM with no guest agent, the entire 3 s tick is a single `GetStats` round-trip
- Per-VM stats SSE: 30 s TTL cache (`guestInfoCache`) around the qemu-ga `InterfaceAddresses` / `GetHostname` calls. These hit libvirtd → virtio-serial → guest agent process inside the VM and were the heaviest per-tick cost; the data they return (primary IP, hostname) only changes on DHCP renewal or guest reconfiguration, so 9 in 10 ticks now read from cache. Entries are dropped when the cached state turns non-running so a stop/start cycle always re-fetches from the live agent
- Per-VM stats SSE: `GetStats` now passes a narrowed bitmask (`VM_STATS_MASK = CPU_TOTAL | VCPU | INTERFACE | BLOCK = 58`) instead of `0` (default set). Drops `BALLOON` — which forces libvirtd to query the qemu monitor socket for memory-balloon driver state every tick — and `STATE`, neither of which were consumed. Added the relevant `virDomainStatsTypes` constants to `libvirtConstants.js`
- Stats SSE tick interval bumped from 3 s to 5 s on both `/api/stats` and `/api/vms/:name/stats`. Disk/net throughput pills are smoothed averages so the slower update is barely perceptible; libvirtd CPU when the UI is open drops by ~40% on top of the per-tick savings above. Doc references updated (`docs/spec/HOST-MONITORING.md`, `docs/spec/API.md`, `docs/spec/UI.md`)

## 2026-04-29

### New Features
- **Tiny Samba container app** — declarative SMB file server. Server / Users / Shares form UI; per-share host source picker (Local container files or any wisp storage mount + sub-path); per-user RW/RO access dropdowns; Apple-extensions toggle. Live reload via `tiny-samba reload`; restart required only for server-level changes or when the share mount layout changes
- App registry gains two flags: `requiresRoot: true` (auto-sets `runAsRoot` at create) and `defaultServices: [...]` (seeds `container.services[]` at create so `<container>.local` advertises the right mDNS records out of the box, e.g. `_smb._tcp` for tiny-samba)
- App modules can export `requiresRestartForChange(oldAppConfig, newAppConfig)` to mark specific changes as restart-only; backend ORs that with a structural mount-layout-changed check so adding/retargeting a bind mount on a running app container always triggers `pendingRestart`
- App `getDefaultAppConfig(ctx)` and `validateAppConfig(new, old)` now receive context — `containerName` for sensible defaults, prior config for merging unchanged secrets forward
- Single-line `pino-pretty` log output in dev (`NODE_ENV=development`); production keeps default Pino JSON
- Atomic JSON writes for `wisp-config.json`, `container.json`, and `oci-image-meta.json` (stage to `*.tmp.<pid>.<ts>.<rand>`, fsync, rename); orphan temp files cleaned at backend startup
- **JWT moved to HttpOnly cookies** with double-submit CSRF (`wisp_session` HttpOnly + `wisp_csrf` non-HttpOnly, `SameSite=Lax`, 24 h). `Authorization: Bearer …` and `?token=…` paths removed; frontend stops touching `localStorage` for auth. New `POST /api/auth/logout` endpoint and a Sign out button at the bottom of the left panel. Multi-tab logout via a `wisp_logout` localStorage signal
- Container start auto-pulls the image if it was removed under us (`ctr -n wisp image rm`); container mDNS reconciler refreshes the `<container>.local` A record every 60 s so DHCP-renewal IP changes don't strand a stale record
- 5-minute periodic retry for SMB auto-mounts that failed at boot (server unreachable / NIC up later)
- USB section: warning row when an attached host device disappears (no auto-detach — operator decides what to do with the stale `<hostdev>`)

### Bug Fixes (audit campaign — see `docs/review/2026-04-28/`)
- Backup `POST /api/vms/:name/backup`: dropped the unrestricted `destinationPaths` body field; require `destinationIds` (closed a write-anywhere primitive that combined with prior path-traversals)
- VM `attachDisk` / `attachISO` / create-time CDROM and disk source paths constrained to the image library or per-VM directory; libvirt can no longer open arbitrary host files (e.g. `/etc/shadow`) as block / CDROM devices
- SMB credentials passed to the kernel via `mount.cifs credentials=` file (mode 0600); password no longer appears on `mount` argv / `/proc/<pid>/cmdline`. `wisp-mount` no longer `source`s the JS-generated config — strict allow-listed key=value parser. JS layer rejects `\n`/`\r`/`,` in `share`, `mountPath`, `username`, `password`
- WebSocket consoles enforce same-origin via `Origin` header allow-list (CORS doesn't apply to WS); rejection close `1008`
- Image library upload cleans up partial files on truncation (`data.file.truncated`) or pipeline error — closes a disk-fill DoS
- Login rate-limit map now sweeps expired entries every 60 s and caps at 10 000 distinct IPs (was unbounded)
- Auth hook matches public paths by post-routing `request.routeOptions.url` (was raw URL; trailing-slash / percent-encoded variants used to bypass)
- `/api/github/keys/:username`: manual redirect handling (rejects 3xx) and 10/min per-IP rate limit
- Plaintext password fallback removed; backend refuses to start on a non-scrypt `wisp-password` file (run `wispctl password` to repair)
- `routeErrors.handleRouteError` redacts absolute paths and UUIDs from response `detail` and caps at 500 chars; raw stderr still logged server-side
- `wisp-netns ipv4 <name> [ifname]` validates `ifname` (matches the existing `route-add` regex)
- Caddy app `target` validated as `host[:port]` or `scheme://host[:port][/path]` (rejects `\n` / `\r` / `{` / `}` — was raw-interpolated into the Caddyfile)
- Snapshot create / revert / delete share `validateSnapshotName` (`^[a-zA-Z0-9 ._-]+$`, max 64 chars)
- Container mount PUT: per-route `bodyLimit` set just above `MOUNT_FILE_CONTENT_MAX_BYTES` (rejects oversized payloads at the parser, not just the handler)
- Image library DELETE / PATCH refuses with 409 when any VM still references the file (`<disk source>` matches absolute path); operator detaches first
- `removeMount` refuses with 409 when any container's `mounts[*].sourceId` references it (mirrors `assertBridgeNotInUse`)
- `/api/stats` and `/api/containers/stream` SSE now emit `{ error, detail, code? }` frames on failure (was silent skip)
- Frontend `api/client` uses `data.error` before `data.message` (matches the documented WISP-RULES contract)
- `auth.js` and `diskSmart.js` throw via `createAppError` with stable codes (no plain `new Error`)
- `containerManagerNetwork.discoverIpv4InNetns` switched to exponential backoff (matches sibling `waitForStop` / `waitUntilTaskStoppedOrGone`)
- `IconPickerModal` focuses the search input via `useLayoutEffect` (was `setTimeout(50)`)
- `XMLModal` surfaces the error message in the displayed text instead of silently swallowing
- Password change closes all live SSE / WebSocket connections and re-issues fresh cookies against the new secret — pre-rotation tokens can no longer keep streaming, and the user who changed their password isn't bounced to /login
- 22 backend `console.*` log sites routed through Pino (`connectionState.logger` / `containerState.logger` / `mdnsManager.state.logger`); three boot-time fallbacks left with comments where Pino isn't available yet
- Container response schemas: added to `GET /api/containers` (rest deferred — Fastify silently strips non-declared response fields, high blast radius)

### Bug Fixes (post-audit follow-ups, same day)
- **VM delete on UEFI domains** failed with `cannot undefine domain with nvram` — `VIR_DOMAIN_UNDEFINE_NVRAM` / `KEEP_NVRAM` were declared as `0x2` / `0x4` but the libvirt enum is `1 << 2` / `1 << 3` (`0x4` / `0x8`). The wrong flag was being set on every UEFI delete; KEEP_NVRAM was even worse — it was actually `NVRAM` (delete the file), the opposite of what the operator picked
- **Frontend WS proxy** now forwards `Origin` and `Host` across the upgrade hop. `@fastify/http-proxy`'s default `defaultWsHeadersRewrite` carries only `cookie`, dropping Origin and Host — the backend's same-origin check then saw no Origin and rejected with close `1008` ("origin not allowed"). Manifested in noVNC as a connection failure on the VM Console tab
- **Newly-created VM Overview no longer freezes at "stopped"** even after the sidebar correctly tracks state. The list SSE listener used to call `deselectVM` whenever the selected name was missing from the latest frame — fired during the brief race after `selectVM` set `selectedVM` but before `getVM` resolved (and before the libvirt domain event for the new VM had reached the SSE), nulling `selectedVM` and stranding `vmConfig` outside the SSE listener's `prev.selectedVM && prev.vmConfig` gate. Fix: gate auto-deselect on `!configLoading && !actionLoading`. Symmetric fix in `containerStore`
- `api/sse.js`: `setTimeout(() => controller.abort(), 90s)` referenced an outer `controller` that `close()` nulls. If the timeout fired after a close, `null.abort()` threw `Cannot read properties of null (reading 'abort')`. Fix: capture controller per-attempt; `clearTimeout` in `finally`

### Bug Fixes
- Form fields render at consistent height — `.input-field` now sets explicit `h-[34px]` so native `<select>` chevron padding doesn't make selects taller than inputs
- Validate container names on every `/api/containers/:name/*` route (path-traversal hardening); run-log download uses RFC 5987 `Content-Disposition`
- Validate VM body names on `POST /api/vms` and `POST /api/vms/:name/clone`; reject unknown body fields (`additionalProperties: false`); align name max length at 128
- Redact `?token=` from request URLs in logs (Pino `req` serializer + custom not-found handler) — JWTs from SSE/WebSocket URLs no longer reach `journald` / `stdout`
- `wisp-bridge` validates `--file-name` against the netplan filename pattern and asserts the resolved path stays under `/etc/netplan/` (defense in depth)
- SSRF hardening: pin DNS resolution via `undici.Agent`, follow redirects manually with re-validation on every Location, expand private IPv4/IPv6 ranges (CGNAT, multicast, IPv4-mapped IPv6, etc.); applies to user URL downloads and preset image downloaders
- Cloud-init password no longer silently downgrades to the literal `***` when re-saving an unchanged password — the hashed password is now persisted as `passwordHash` in `cloud-init.json` and re-emitted when the placeholder is sent back
- Cloud-init `user-data` / `meta-data` emitted via `js-yaml` (was hand-rolled template literals); route schema also rejects CR/LF in user-controlled fields
- Settings file writes serialise read-modify-write inside the mutex (was prone to lost updates on concurrent `PATCH /api/settings`)
- SSRF: also detect IPv4-mapped IPv6 in Node's normalized hex form (`::ffff:7f00:1` ≡ `127.0.0.1`)
- Storage mounts: `mountPath` must resolve under `/mnt/wisp/`; `wisp-mount` re-asserts it via `realpath -m` (admin-to-root hardening)
- VM rename now relocates the on-disk directory in lockstep with the libvirt rename, rewrites every absolute path in the domain XML (disks, NVRAM, loader), and redefines snapshot memory file paths. The source dir is **inferred from the XML's actual file paths**, not from `getVMBasePath(oldName)` — converges legacy state where a prior pre-fix rename left files at a directory whose name no longer matches the libvirt domain name. Refuses to rename when the target dir already exists
- VM clone now copies disks into the **new** VM's directory (was writing into the source VM's dir), so subsequent rename/delete of the clone behaves predictably; clone also copies the source NVRAM file into the new dir so the clone never shares NVRAM with the source
- VM delete only passes `VIR_DOMAIN_UNDEFINE_NVRAM` when the NVRAM file lives inside the VM's own directory; legacy/shared NVRAM files are kept (`KEEP_NVRAM`) so deleting one VM cannot corrupt another
- VM delete with `deleteDisks=false` now leaves the per-VM directory completely untouched (was selectively removing cloud-init artefacts but keeping disks, leaving half-cleaned state)

### Bug Fixes (audit campaign — plan-3 Low / Info / state-sync Low)
- Frontend serves CSP, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin` on every response (`style-src 'unsafe-inline'` only, to keep xterm/noVNC working); HSTS deliberately left to the upstream proxy
- Mount API never returns the SMB password (the masked `***` placeholder is gone). Response now carries `hasPassword: boolean` so the UI can render a "saved" affordance without holding any secret-shaped string. Update PATCH semantics: omit / empty `password` preserves the stored value; the frontend only sends `password` when the user actually typed one
- WebSocket consoles (VNC + container shell) close with a small set of generic reasons (`invalid name`, `vnc unavailable`, `exec failed`) instead of leaking `err.message` text — full detail still logged server-side
- Container delete deregisters mDNS *after* `Tasks.delete`, not before — closes the brief "name gone, container still serving" window
- `oci-image-meta.json` read-modify-write in `listContainerImages` serialises through a single-writer mutex (the periodic update checker and the UI both hit this path concurrently)
- `listBackgroundJobs` tolerates a single store throwing — the aggregator returns the others instead of blanking the panel
- SMB and disk mount tmp dirs no longer touch `process.umask` (was process-global and would race with concurrent file-create sites); `mkdtemp({mode: 0o700})` plus per-file `mode: 0o600` writes are sufficient
- Library download write stream opens with `O_EXCL` (`createWriteStream({flags:'wx'})`) so a symlink swapped between `findUniqueFilename`'s `access` check and the write fails the open instead of following the link
- Backend warns on stderr at boot when `config/runtime.env` permissions exceed `0o600` (the install/setup pipeline already chmods 0600; this is the safety net for hand-edited deploys)
- Docs: `AUTH.md` documents the `trustProxy` requirement for `request.ip`-based rate limiting; `VM-MANAGEMENT.md` documents out-of-band rename behaviour; `BACKUPS.md` documents `vmBasePath` portability across `vmsPath` changes; `STORAGE.md` documents the new `hasPassword` response field

## 2026-04-28

### New Features
- **Container mounts: new tmpfs mount type** (in-memory, no host backing). Configurable size cap (1–2048 MiB, default 64); rejected fields: `sourceId`, `subPath`, `readonly`, `containerOwnerUid`, `containerOwnerGid`. Contents are wiped on stop/restart — useful for runtime-state directories like Samba's `/var/lib/samba`, scratch caches, lock/socket dirs. Available via the new `+ tmpfs` button in the Mounts section
- **VM and container sidebars update instantly on backend events** instead of polling on a 5 s timer. `/vms/stream` now pushes on libvirt `DomainEvent` and qemu binary replacement (apt upgrade); `/containers/stream` pushes on containerd events (`tasks/start`, `tasks/exit`, `containers/create`, etc.), every `container.json` write, and image-update job completion. The list cache shape was trimmed to only what the sidebar renders (drops `pid`, `cpuLimit`, `memoryLimitMiB`, `restartPolicy`, `autostart`, `uptime`, `pendingRestart` from the container list payload, `autostart` from the VM list payload — all still served by the detail endpoints)
- All `container.json` writes now go through a single `writeContainerConfig` helper (twelve scattered call sites consolidated, two duplicate private helpers removed); fans out a config-write notification consumed by the new container list cache
- Removed the **Refresh interval** setting from App Config and the `refreshIntervalSeconds` field from `wisp-config.json` — the SSE streams it drove are now event-driven. Existing config files with the field are silently ignored

### Bug Fixes
- **Container Mounts "Restart required" badge no longer sticks after restart.** The section's badge was driven by client-side state that was never reconciled with the backend; mount CRUD now persists `pendingRestart: true` server-side (cleared on container start, mirroring the app-container pattern) and the section reads that flag directly
- **VM Advanced settings (Boot Menu, Firmware, Video Driver, Graphics, Boot Order, vTPM, VirtIO RNG, Mem Balloon, Guest Agent, Machine Type, CPU Mode, Nested Virt) now reflect saved values immediately on running VMs.** `getVMConfig` was reading **active** XML for everything except `iconId`/`localDns`, while `DomainDefineXML` writes to **inactive** XML — so saved edits to a running VM looked like they didn't stick until the next start, and the toggle would visually snap back after the auto-refresh. Switched the detail view to read inactive XML for all persisted config; `getVNCPort` keeps its active-XML read for the runtime VNC port
- **Deleted containers no longer linger in the sidebar.** The containerd `/containers/delete` event fires before `rm -rf` of the container directory, so the cache refresh it triggered still saw the file on disk. Added a final cache refresh after `rm` completes so the sidebar reflects the deletion
- **VM and container detail panels now show the error message instead of an infinite spinner** when a missing entry is selected (e.g. clicking a sidebar entry whose container/VM was just deleted). Previously a 404 left `loading: false, config: null`, but the panel returned a spinner for `!config`, so the error was swallowed

## 2026-04-27

### New Features
- VM detail page status line now shows a **Guest agent: connected/disconnected** pill when the domain has a qemu-ga channel configured

### Bug Fixes
- **VM Local DNS hostnames stop resolving after backend restart until the VM page is opened.** mDNS publishing for VMs was driven by the per-VM stats SSE stream — re-registration only ran while a user had the VM detail page open. After a backend restart no warm-up ran for VMs (containers had one), so hostnames went dark until someone navigated to the VM and the SSE stream re-published them as a side effect. Replaced with a backend reconciler (`vmMdnsPublisher`) that subscribes to libvirt `DomainEvent` + per-domain `AgentEvent` signals, runs an initial reconcile at boot, and keeps a 45 s safety-net interval; the SSE stats stream is now side-effect free for mDNS
- **`systemctl restart avahi-daemon` no longer recovers Local DNS entries.** The `NameOwnerChanged` watch in `mdnsManager` called `bus.addMatch(...)` — a method that doesn't exist as a public API in dbus-next 0.10.x. Watch installation threw at startup with `bus.addMatch is not a function`, the error was caught and only logged, and the signal listener was never attached. So `reregisterAll` never fired when avahi restarted. Removed the broken call: dbus-next auto-installs the match rule when you attach a listener on the proxy iface (`iface.on('NameOwnerChanged', ...)`), so the listener attachment alone is sufficient

## 2026-04-26

### Bug Fixes
- Container Mounts: saving a new row no longer leaves a duplicate draft alongside the persisted one (regression from earlier same-day edit-mode-preservation fix; the just-saved draft is now skipped from preservation when its name/path matches a row that just appeared on the server)
- Escape key inside an input / textarea / select / contenteditable no longer triggers the global "navigate to Host overview" handler on the Container/VM routes; only Escape on non-form elements navigates

## 2026-04-26

### New Features
- Container bind mounts under **runAsRoot** now get a per-mount **idmapped mount** (size:1) so files written by the configured in-container UID/GID land on the host owned by the wisp deploy user — no more `sudo` needed to clean up root-in-container artifacts
- New **Owner uid:gid** column in the container Mounts table (visible only when runAsRoot is on, Local mounts only): pick which in-container UID/GID is the "writer" through this mount; defaults to `0:0` (root). Writes by other in-container UIDs fail with `EOVERFLOW` — exactly one writer per mount by design
- `containerd.sh` setup probes the installed `runc` version and warns when `< 1.2.0` (required for per-mount idmapped mounts)

### Bug Fixes
- Container Mounts: row no longer exits edit mode mid-edit when an SSE tick from the container store hands the section a fresh `config` object; reset is now keyed to container switches and content changes, not object identity
- Data tables: action icon row no longer wraps to multiple lines on narrow widths (affected mounts, env, USB, networks, snapshots, disks, storage, bridges, backups)
- Bump frontend `postcss` to 8.5.10 via `npm audit fix` (transitive advisory)

## 2026-04-24

### New Features
- README gains a Screenshots section with VM, container, and host views; VM overview shown up top

### Bug Fixes
- Ubuntu cloud image download now resolves the latest LTS dynamically from Canonical's simplestreams catalog instead of a hardcoded list, so new LTS releases are picked up automatically (with a fallback list on network failure)
- Bump `fast-xml-parser` to 5.7.1 for CDATA/comment injection fix (GHSA-gh4j-gqv2-49f6); relevant because `buildXml` is fed user-controlled values before `DomainDefineXML`

## 2026-04-20

### New Features
- Container directory mounts can be sourced from a Storage mount: new **Source** column (Local by default; dropdown of configured SMB shares / adopted drives) plus a **Sub-path** input. Adopted-drive content backs the bind mount directly — no extraction into `files/`. Alert badge on rows whose Storage source is missing or not currently mounted.
- Container start performs a pre-flight check on Storage-sourced mounts (referenced storage exists, currently mounted, sub-path resolves inside the storage root) and fails fast with actionable errors before hitting containerd.
- Host Mgmt → **Storage** replaces **Network Storage**: unified SMB shares and adopted removable drives in one SectionCard, with a live "Detected drives" table for unadopted block devices
- Removable drive auto-mount: adopted disks (keyed by filesystem UUID) mount on insertion, lazy-unmount on surprise removal, and reconcile at backend startup
- New `wisp-mount` privileged helper (replaces `wisp-smb`) — supports `smb mount|check`, `disk mount`, `unmount`, and `unmount-lazy`; `install-helpers.sh` removes the legacy `wisp-smb` automatically
- Disk detection via `/dev/disk/by-uuid/` + `/run/udev/data/b<maj>:<min>` (no `udisks2` dependency); hotplug via `fs.watch`, pushed to `/api/host/disks/stream` SSE
- Supported removable filesystems: `ext4`, `btrfs`, `vfat`, `exfat`, `ntfs3` (ntfs3 forced read-only)
- Hard-converge on startup: mounts under `/mnt/wisp/` that aren't in `settings.mounts` are lazy-unmounted so the on-disk state always matches the config

### Breaking
- `settings.networkMounts` → `settings.mounts` (type-discriminated: `"smb"` | `"disk"`); `settings.backupNetworkMountId` → `settings.backupMountId`; mount `path` field removed in favour of `mountPath`
- `/api/settings/network-mounts/*` moved to `/api/host/mounts/*`; full-array mount replacement via `PATCH /api/settings` is gone — use per-row POST/PATCH/DELETE
- Error codes renamed: `NETWORK_MOUNT_*` → `MOUNT_*`

## 2026-04-20

### New Features
- URL-addressable views: `/host/:tab`, `/vm/:name/:tab`, `/container/:name/:tab`, `/create/vm`, `/create/container` — browser refresh and deep links now land back on the same page and tab
- Host tabs reshuffled: OS Update moved out of "Host Mgmt" into a new top-level **Software** tab (replaces "Image Library"), stacked above the image list; pending-update badge moves with it
- Host "reboot required" signal — amber badge on the Restart button and OS Update card when `/var/run/reboot-required` is present (Debian/Ubuntu) or the running kernel differs from the installed one (Arch); triggering packages listed in the tooltip
- VM stale-qemu signal — list row and Reboot action flag VMs whose qemu binary was replaced on disk (e.g. after a qemu/libvirt upgrade) so a restart into the new binary is visible
- Image Library "Checked …" status always reports the update count found, so the Check button's effect is visible even when zero

### Bug Fixes
- Shell top bar height unified across Host / VM / Container views; left-sidebar Host row no longer stands taller than the tab row next to it
- OCI image Modified timestamps no longer reset to "just now" on every update check — pinned per (ref, digest) via a sidecar so idempotent re-pulls don't bump the column
- Container `updateAvailable` is now derived at read time from digest drift rather than persisted, so stale flags can no longer stick across start/stop cycles
- Container overview drops the redundant Restart button from the update banner; the primary Restart action sits directly above it in the header

## 2026-04-18

### New Features
- Per-run container logs: every start writes a fresh `runs/<runId>.log` + sidecar (`startedAt`, `endedAt`, `exitCode`, `imageDigest`); newest 10 runs retained per container
- Container logs UI: run picker replaces the session/all toggle — pick any recent run, green dot for the active one, red dot for non-zero exit
- Clear-viewer, insert-mark, and download-run controls in the logs toolbar; clear and mark touch only the client buffer

### Breaking
- Dropped `sessionLogStartBytes` from `container.json` and the legacy single `container.log`; `/api/containers/:name/logs` now takes `?runId=` instead of `?scope=`; new `GET /api/containers/:name/runs` and `GET /api/containers/:name/runs/:runId/log`

## 2026-04-18

### Docs
- README rewritten around the actual VM + container feature set, positioning vs Proxmox/Arcane, and the install flow

## 2026-04-18

### New Features
- In-process DNS forwarder on 169.254.53.53 for containers — wisp-backend binds UDP+TCP 53 on the stub IP (via `CAP_NET_BIND_SERVICE`), answers `.local` queries through avahi DBus, and relays everything else to the host's upstream resolver. Same-host container→container `.local` now resolves through the same path, obsoleting the shared `/etc/hosts` bind mount

### Bug Fixes
- Container `.local` publications survive avahi-daemon restarts — `mdnsManager` subscribes to DBus `NameOwnerChanged` and re-registers every entry when avahi reappears
- Containers see `/etc/hosts` updates for new mDNS registrations in real time — mdnsManager writes the shared hosts file in place instead of rename-over, so bind mounts track inode content
- `.local` resolution survives host reboots — `wisp-backend.service` re-asserts `169.254.53.53/32` on `br0` on every boot (runtime-only address, otherwise dropped at reboot)
- `install.sh` re-templates systemd units on update so unit-file changes propagate without a manual `wispctl svc install`
- Bump backend `protobufjs` to 8.0.1 / 7.5.5 for arbitrary code execution (GHSA-xq3m-2v4x-88gg)
- Bump frontend `@fastify/static` to 9.1.1 for directory-listing path traversal (GHSA-pr96-94w5-mx2h) and encoded-separator route guard bypass (GHSA-x428-ghpx-8j92)

## 2026-04-17

### New Features
- OCI image update checker: hourly background sweep plus manual bulk and per-image triggers in the Image Library
- Containers flagged with `updateAvailable` / `pendingRestart` when their image's digest moves upstream; restart re-prepares the snapshot from new layers
- `imageDigest` and `imagePulledAt` stamped on `container.json` at create time to detect future drift
- Container `.local` resolution via systemd-resolved stub on `br0` (link-local 169.254.53.53) — apps inside containers can now resolve mDNS hostnames without per-container setup

### Bug Fixes
- Container start always rebuilds rootfs snapshot from current library image and clears stale `updateAvailable` flag — fixes "Restart required" banner sticking after a restart and silently no-op restarts when a prior digest back-fill had already made the flag stale
- Same-host container `.local` resolution via shared `/etc/hosts` bind mount maintained by `mdnsManager.js` (working around avahi refusing to answer its own host's mDNS queries). No privileged helper; backend writes `/var/lib/wisp/mdns/container-hosts` directly
- Install `169.254.53.53/32 dev eth0` route in container netns after CNI ADD — without it, containers on br0 used the stub resolver via their default gateway and all DNS timed out
- Silence Caddy reverse_proxy per-disconnect WARNs that spam logs from SSE clients
- Bump backend fastify to patch content-type validation bypass (GHSA-247c-9743-5963)
- Bump frontend @fastify/http-proxy and @fastify/reply-from for connection header abuse (GHSA-gwhp-pf74-vj37) and content-type bypass (GHSA-247c-9743-5963)

## 2026-04-16

### New Features
- Custom App Containers: hardcoded app templates with dedicated config UIs instead of generic env/mounts
- App registry pattern (backend + frontend) for organizing app modules
- Caddy Reverse Proxy app: domain, wildcard TLS via Cloudflare DNS, host-based reverse proxy entries
- Eject app container to generic (one-way, preserves generated config)
- Zot OCI Registry app: private container image registry with optional htpasswd auth
- Live reload for app containers (Caddy reloads config without restart)
- Non-interactive container exec (`execCommandInContainer`) for one-shot commands
- Loopback interface brought up in container network namespaces (fixes localhost binding)

## 2026-04-15

### New Features
- Container secret env vars with structured shape and envPatch delta updates
- OCI image picker and local-image shortcut on container create
- CNI bridge networking for containers so the host can reach them
- Session vs all logs for containers (persisted session start offset)
- Interactive container shell console (xterm + containerd exec)

### Bug Fixes
- Pass container MAC under `args.cni.mac` for bridge CNI
- Icon-only Browse button on container image field
- Reliable favicon transparency on Safari
- Use upstream `resolv.conf` for container DNS on systemd-resolved hosts

### Docs
- README reframed around the homelab-focused, opinionated-simplicity intent
- Project rules migrated to `CLAUDE.md` (root + scoped `backend/src/lib` and `backend/src/routes`)
- Added changelog workflow: `CHANGELOG.md` updated before every push

## Initial release
- First commit; baseline Wisp VM and container management app.
