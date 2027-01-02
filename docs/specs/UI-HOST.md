# UI: the host pages

What the Host panel's tabs show and do. The shell, the side list and the shared
components: [UI.md](UI.md). How a page shows, edits and acts: `docs/FRONTEND-RULES.md`.

## The panel

- A header with the tabs **Home**, **Overview**, **Host Mgmt**, **Software**, **Backups**
  and **App Config**, and **Power Off** and **Restart**, which ask first. While either
  runs, both are off.
- **Software** carries a dot for a Wisp update, pending OS packages or a pending reboot,
  and its tooltip says which. **App Config** carries one while the last attempt to get or
  renew the certificate failed. Restart carries one while a reboot is pending.
- On phones the tab strip can scroll a dotted tab out of sight, so the header's Host icon
  carries the dot too.

## Tab: Home

The launcher and the landing page: a tile for each service this Wisp publishes. The server
derives it from what runs, so it is complete with no configuration
([API-WORKSPACE.md](API-WORKSPACE.md)); the edit mode adds only the user's own touches.

### Which tiles there are

A tile is a link: **a workload that publishes no URL has none**. Links come from three
places, one tile per URL:

1. an app's published links, asked of every app container
   ([CUSTOM-APPS.md](CUSTOM-APPS.md));
2. `_http._tcp` and `_https._tcp` mDNS services of containers with Local DNS on;
3. links the user added.

- A derived link belongs to the workload its target names (by name, `.local` name, guest
  hostname or address), and shows that workload's state. A link without a target is its
  publisher's own address and belongs to the publisher. A target that is no workload here
  makes an external tile, without a state. A link the user added belongs to none.
- Of links with one URL the earlier source wins, and within a source the one whose
  container runs. The edit mode names the publishers that lost. One container publishing a
  URL twice is no conflict.

### What it shows

- A greeting, a line of counts, then the groups. **Ungrouped** is last, without a label
  when it is the only group. An empty group shows only in edit mode.
- State is light: a running workload's icon glows and breathes, a stopped one is dimmed
  and says "asleep", a broken container or runner says "broken" in red, an external one
  says "elsewhere". An amber dot says an image update is available. All motion stops
  under `prefers-reduced-motion`; a lit tile keeps a still glow.
- A tile opens its URL in a new tab; its cogwheel opens the workload's page, and an
  external tile has none.
- One design in both themes: light lifts each mix toward white, dark sinks it toward the
  surface and lets the accent emit.

### Edit mode

- Groups are added, renamed, reordered and deleted; a deleted group's tiles go to
  Ungrouped. Ungrouped has none of these.
- Tiles are hidden, renamed, given another icon, moved to a group and ordered within it. A
  hidden tile stays visible here, so it can come back. Only an added link can be removed.
- Renaming an added link changes the link. Renaming a derived tile keeps it following its
  workload.

## Tab: Overview

Cards for the CPU, memory, storage, network, software and hardware. What each figure is:
[HOST-MONITORING.md](HOST-MONITORING.md).

- A figure the host does not give (temperature, power, swap, board) is left out.
- A hybrid CPU's cores show as performance and efficiency cores.
- The memory bar is what is used, then what is cached; swap has a bar of its own.
- The hardware table is in three parts: **Main** (RAM, drives, network and storage
  controllers), **I/O** (display, audio, USB) and **Misc**. A drive is under its
  controller. PCI bridges are left out.
- A PCI device's temperature is the sensor's with its address. A drive's is its SMART
  reading, else its NVMe sensor's. The board's is the first ACPI zone.

## Tab: Host Mgmt

- **Network bridges**: the VLAN bridges Wisp manages; add one from a parent and a VLAN id,
  or delete one ([API-HOST.md](API-HOST.md#vlan-bridges)).
- **Storage** ([STORAGE.md](STORAGE.md)): SMB shares and adopted drives, each mounted,
  unmounted, edited or removed from its row, a share also tested. A dot says mounted, not
  mounted, or, for a drive, disconnected. Detected drives are listed below, with Adopt;
  one Wisp cannot adopt says why, and a drive mounted outside `/mnt/wisp` (the system's
  own) is not listed. On phones a tap on a row opens its actions.
- **Backup** and **Scheduled backups**: where backups go, and the daily run
  ([BACKUPS.md](BACKUPS.md)).

## Tab: Software

- **Wisp update** ([UPDATES.md](UPDATES.md)): the version, Check, Update, the release
  notes and the channel. Changing the channel checks again at once.
- **OS update** ([HOST-MONITORING.md](HOST-MONITORING.md#os-updates)): Check, Update with
  the count, and the list of packages with the time of the check it comes from. A package
  manager held by something else shows as "try again", never as a failure. A pending
  reboot shows with its reasons and a Restart.
- **Image library**, below.

## Image Library

A card on the Software tab, and a picker where a VM or a container takes an image. What
the actions do: [IMAGE-LIBRARY.md](IMAGE-LIBRARY.md).

- The type filter decides what Upload takes: a VM's ISO or disk image, or under **OCI** an
  image archive. OCI also has the update check for every image, with its progress and the
  last check's time above the table. A `localhost/` image is this host's own and is never
  checked.
- **An image's versions are one row**, by repository. A repository with one image is that
  image's row. One with several shows how many and the newest one's time, starts closed,
  and opens to a row per version, newest first.
- **An image in use says by what**: the containers and runners that use it, or for a
  closed repository how many versions are in use. When Wisp cannot read them all it says
  "Use unknown".
- The picker is the same table with Select, limited to what the caller can use.

## Tab: Backups

One card per workload that has a backup, whose last attempt failed, or whose backup or
restore runs now; the first backup starts on the workload's own page. Existing workloads
come first. A deleted workload keeps its card while it has backups. A renamed workload's
card holds the backups taken under its earlier names too. A deleted workload and a later
one of the same name have a card each. A broken container's card says "record
unreadable" and holds the backups of the folder with its name; its restore in place is
off, and says to delete the container and restore as new.

- The closed card says it all: the automatic backup of a container, the state, how many
  backups and their size. The state is the running job, else a dot: red when the last
  attempt failed (with the last good backup's age), amber when the newest is older than 26
  hours under the schedule or 7 days without it, green otherwise. A deleted workload's is
  grey, unless its last attempt failed.
- **Back up now** is off, with the reason, while the workload's state or a job on it does
  not allow it.
- Open, a card lists its backups with their origin, place and size. **Restore as new**
  asks for a name. **Restore in place** is for a stopped container: it asks for the
  container's name and offers a safety backup, on by default. **Delete** asks first.

## Tab: App Config

In this order; what each setting means is in [SETTINGS.md](SETTINGS.md).

- **This server**: the name and the advertised URL; LAN discovery as a switch.
- **Storage paths**: of the VMs and the image library.
- **Password**.
- **SSH keys**: add, import from GitHub, default for new VMs, rename, remove.
- **Single sign-on** ([AUTH.md](AUTH.md)): the provider, and the redirect URI to register
  with it, to copy. The switch is off with its reason until the issuer, the client ID and
  the secret are stored.
- **Certificate** ([CERTIFICATES.md](CERTIFICATES.md)): the domain, whether a token is
  set, and the state: what the running job is doing, until when the certificate is valid
  and when it renews, and the last attempt's failure beside a certificate that still
  serves. Renew now; Remove, which asks first.
- **API tokens** ([AUTH.md](AUTH.md)): create and revoke. A new token's text shows once.
  Agent is the scope offered first. Below, the lines that install the `wisp` CLI from this
  Wisp, to copy ([CLI.md](CLI.md)).
