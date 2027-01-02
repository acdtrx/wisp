# UI

The shell around every page, the left panel, the URLs, and what all workload pages share.
Each page has its own file: [UI-HOST.md](UI-HOST.md), [UI-VM.md](UI-VM.md),
[UI-CONTAINER.md](UI-CONTAINER.md), [UI-RUNNER.md](UI-RUNNER.md). The look, and how a
view, an edit and an action behave, are in [FRONTEND-RULES.md](../FRONTEND-RULES.md).

## Shell

A top bar, a left panel with the host and the workloads, and the page beside it. The
browser tab is titled with the server's name, so tabs on several servers can be told
apart.

- **An open layer takes the keyboard.** A modal, a popover or the phone's drawer is a
  layer: Escape closes only the top one, Tab stays inside a modal or the drawer, and focus
  returns to the opener. A click beside a modal closes nothing, so typed input is not
  lost; one beside a popover closes it.
- A help icon shows its text on hover, and on a tap or click, since a touch screen has no
  hover.

### Responsive behavior

Below 1024 px:

- The left panel is a drawer, opened by a button in the top bar and closed by any
  navigation. The top bar takes a second row, for the host's stats, which scroll sideways.
- **The consoles are desktop only**: their tabs are hidden. Everything else works on a
  phone, though creating and dragging workloads is made for a desktop.
- What a desktop reveals on hover is always visible.
- A page's header puts its actions on a row of their own.

Below 640 px, a phone's width:

- Wide tables keep their main columns and put the rest under the first.
- A modal is a sheet from the bottom, and the drawer is as wide as the screen.

On any touch device:

- Text fields are at least 16 px, because iOS zooms the page into a smaller one and never
  back out. This asks whether the device is touch, not how wide it is: an iPad is wide.
  Pinch zoom stays on.
- The safe-area insets pad the shell, so nothing sits under the notch or in the home
  indicator's gesture band.
- Wisp can be pinned to the home screen. A service worker lets it start with the server
  unreachable ([ARCHITECTURE.md](../ARCHITECTURE.md)), but there is no offline use.

## Top Bar

- **The brand** is a link to Home.
- **The server's name.** When other Wisp servers are found on the network
  ([DISCOVERY.md](DISCOVERY.md)) it opens a menu of them, each with the host its link goes
  to and its version, and each opening in a new tab.
- **Host stats pills**: CPU, RAM, disk, network, and how many VMs, containers and, once a
  runner exists, runs are on. A figure Wisp could not read is a dash. While the events
  stream is connecting, or when Wisp refused it, that shows here in their place.
- **Background jobs**: every job the server lists, whoever started it, with its step and
  progress. The badge counts the running ones. A finished row can be dismissed, which
  hides it in this tab only, and goes by itself when the server forgets the job. A reload
  loses nothing: the server is the source.
- **Theme**: light, dark, or the system's.
- **Sign out** signs out every tab ([AUTH.md](AUTH.md#losing-the-session)).

## Left Panel

- **Host** opens the host's pages. A dot on it means an available OS or Wisp update, or a
  certificate that could not be got or renewed; its tooltip says which.
- **Workloads** are VMs, containers and runners in one list, filtered by type, searched by
  name, and sorted by name or running first. New VM is disabled, with the reason, on a
  host that cannot run VMs.

A row opens the workload's page. It has the workload's icon in its state's colour, its
name with its marks, one line about it, and its actions.

| | Colour | Marks | Line | Actions |
|---|---|---|---|---|
| VM | Green running, grey off, amber paused, teal shutting down, red crashed | A dot when it needs a stop and start: a saved change waits, or QEMU was replaced since it started | Cores and memory | Start, or Stop and Reboot |
| Container | Green running, amber paused, grey stopped, red broken | "Update" when a newer image was pulled; the countdown to a scheduled restart | Image | Start, or Stop and Restart. Stop also cancels a scheduled restart |
| Runner | Green with a run on, else grey, red broken | "N running" | Image | Run |

A broken container's or runner's row has its name, "Record unreadable" as its line, and
no action.

### Sections

Workloads are grouped under sections the user makes. **Main** is always there, first, and
holds whatever is in no other. It is hidden while it is empty and others exist. A search
hides the empty sections.

**Organize** turns the panel into an editor until **Done** or any navigation:

- A row opens nothing. It is dragged onto a section, or moved with its picker, which works
  by touch.
- A section can be moved, renamed or deleted, all but Main. Deleting one returns its
  workloads to Main.
- Dropping a workload on **Create section**, or picking "New section…", makes a section
  with that workload in it and asks for its name.

## View Switching

The URL is the view, so a refresh or a shared link shows the same page and tab.

| URL | Page |
|-----|------|
| `/host/:tab` | The host: `home`, `overview`, `host-mgmt`, `software`, `backups`, `app-config` |
| `/vm/:name/:tab?` | A VM: `overview`, `console` |
| `/container/:name/:tab?` | A container: `overview`, `logs`, `console` |
| `/runner/:name` | A runner |
| `/runner/:name/run/:run/:tab?` | A run: `overview`, `logs` |
| `/create/vm`, `/create/container`, `/create/runner` | The create forms |
| `/login` | Sign-in |

- `/`, a bare `/host` and any unknown path land on `/host/home`, the landing page. Leaving
  a workload goes to `/host/overview` instead: it means "leave this", not "go home".
- **A workload that is gone** (deleted elsewhere, or never there) shows a page that says
  so, with a way back. It never spins and never leaves by itself.
- **A VM or container renamed elsewhere is followed**: its page moves to the new name,
  found by the workload's `uuid`.

## Workload pages

### Layout

- A page is one column of groups, each a card. On a window of 1280 px and up a second
  column beside them stays in place while they scroll. It holds the figures as a card,
  "Right now", and an index of the page's groups. Narrower, the figures are a row above
  the groups and there is no index.
- **No label or other value moves when a figure changes.** What does not move comes first
  (address, name, uptime), then the live figures. A name too long is cut, with the whole
  text on hover.
- A value Wisp does not have is left out. A rate not known yet is a dash.
- The Console and Logs tabs take the whole page.

### States

- While its configuration loads, a page draws its header from the workload's list entry,
  and the groups show a spinner. A read that fails with nothing shown yet is the error,
  with Retry; over data already shown it is a banner above it.
- An empty list says so in a line.
- While a job runs on the workload, what the server would refuse is disabled and names the
  job.

### Phones

The same groups in one column, with the figures above them on two lines: the identity,
then the live figures without meters. A VM's disk and network rates are each one number
there, both directions summed.

## Login Page

- It asks for the password, and offers "Sign in with SSO" when single sign-on is on.
- With single sign-on on, it goes straight to the provider, except after a failed attempt
  or a sign-out, when it says what happened and waits
  ([AUTH.md](AUTH.md#oidc--sso-login)).
- It says once why a lost session brought the user there, or what went wrong with a
  sign-out.
- A sign-in that never reached the server says to check the VPN or the network.

## Server Unreachable Screen

Shown when the app starts and the server does not answer: usually a pinned app opened away
from the VPN, or a restart.

- It tells apart a server that was never reached, where the advice is the VPN, from one
  that answered but is not ready.
- It tries again by itself, sooner when the network or the tab comes back, and clears once
  the server answers. Retry only skips the wait. The button shows no progress on purpose:
  a failed try takes milliseconds, so it would flicker.
- A slow start shows a spinner after half a second, never a blank page.

## Render Error Screen

An error thrown while a page is drawn shows one screen for the whole app, with the message
and a Reload. It is a last resort: without it a pinned app would be left blank with no way
to reload. Bad data is handled where it arrives.

## Icons

A VM, a container and a runner each have an icon picked from one set, stored with the
workload. A VM's default follows its profile, and the others' is a box. A Home tile takes
the icon of the workload it points at unless it has its own ([UI-HOST.md](UI-HOST.md)).

## Keyboard Shortcuts

Escape on a workload's page goes to `/host/overview`. An open layer takes it first, and so
does a text field.
