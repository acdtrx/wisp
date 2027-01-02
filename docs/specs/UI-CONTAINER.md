# UI: the container page

What a container's page shows and how each thing on it is changed. What every workload
page shares, its layout, states and phone form included, is in
[UI.md](UI.md#workload-pages).

## The page

- **The header** has the container's icon, name and state, the tabs Overview, Logs and
  Console, and its actions: Start, or Stop and Restart. The More menu has Kill, Rename,
  Change icon, Back up now, Delete, and Eject on an app container.
- "Restart to apply" shows while a saved change waits for the next start. While a restart
  is scheduled, the header counts down to it, and Stop cancels it.
- **While a job runs on the container, every change is off and says which job.** Kill
  alone stays on during a stop.
- **The figures**, while it runs: the address, the local name and the uptime, then CPU and
  memory. They come from the stats stream, since the address and the name are there only
  after the start.
- Delete asks first, and offers to keep the files.
- **A broken container's page** has its name, that Wisp cannot read its record, the
  reason, what can be done (repair `container.json` on the server, or delete the container
  and restore it from a backup), and Delete. It has no tabs and no other action.

## The lock

The name, the bridge and the MAC change only while the container is stopped: Rename and
the Network group's Edit are off otherwise, and say to stop it first; the lock by the
group's title gives the reason on hover and on a tap. Everything else can be changed
while it runs.

## Groups

In this order. An app container shows its app's groups first, and neither Environment nor
Storage, because the app owns both.

| Group | Shows | Changed by |
|---|---|---|
| **Image** | The image, and "Update available" when a newer one was pulled | Edit. A restart applies the update. **Use the app's image** on an app container with another image than its app's |
| **Environment** | Each variable | Add, Edit, Remove |
| **Storage** | Each mount: its path, kind, place and size | Add a folder, a file or a memory folder; Edit; Remove; open a file; upload a file, or a zip into a folder kept on this host |
| **Network** | Whether it announces `<name>.local`, its bridge and MAC, the services it announces | A switch for the name. Edit for bridge and MAC. Add and Edit a service while the name is on; Remove at any time |
| **Limits and restarts** | CPU and memory limits, what happens when it stops | Edit |
| **Start-up and backups** | The last backup | Switches: start with the host, include in the nightly backup. Back up now |
| **Advanced** | Command, whether it runs as root, the shared GPU (not on an app that sets it) | Edit |

- A form sends only what was changed.
- Adding a service offers the image's ports that are not announced yet, and suggests the
  type for a known port.
- **A secret is write-only.** Its field starts empty, and left empty keeps what is stored.
  A secret file is never opened: its row says whether it is set, and offers to replace or,
  after a confirm, clear it.
- **What deletes data on this host asks first and names it.** A memory folder, or a mount
  on a host mount, is removed without asking, since its data stays or was never kept.

## App containers

| App | Lists | Groups with Edit |
|---|---|---|
| Caddy | Sites | — |
| Zot | Users | Address; Sign-in (SSO) |
| Jellyfin | Libraries | Published address, with a switch for the GPU |
| Tiny Samba | Shares; Users | Server |

- **A row is saved by itself but sent with the whole app config**, so one change runs at a
  time: the app's other rows and switches are off meanwhile.
- Caddy's sites show their full name once Wisp holds a certificate. Its **Certificate**
  card has the domain and the date it is valid until, or says that no site is served
  without one, and leads to Host → App Config, where it is set up.
- Removing a Samba share kept on this host asks first, as does moving one to a host mount.
  A Samba user who is the only one of some share cannot be removed. Renaming a user keeps
  their access.
- A renamed Zot or Samba user needs a new password.

## Logs

One run at a time, followed as lines arrive.

- **The run picker** lists the runs, newest first, with when each started, how long it ran
  and its exit code. The dot beside it is green for a run that is on, red for one that
  ended with an error, grey otherwise. While the newest run is picked, the tab goes on to
  the next one when it starts.
- A run ends when its process does, with that moment as its end, whatever Wisp was doing
  to the container then, and the tab shows it without a refresh.
- A filter, **Clear**, **Mark** (a line of your own, to find a moment again), **Download**
  (the run's whole log) and **Auto-scroll**, which stops when you scroll up. Clear and
  Mark touch only what is on screen.

## New container

A name, and an image or one of the apps, which fills in its image. The image is typed, or
picked from the image library and then taken as it is listed. The container is made
stopped, so it can be set up before its first start. Its page opens when it is ready, if
the user is still on the form; the create goes on either way.
