# UI: the runner pages

What a runner's page and a run's page show, and how each thing on them is changed. What
a runner and a run are: [RUNNERS.md](RUNNERS.md); the requests:
[API-RUNNERS.md](API-RUNNERS.md). The shell, the sidebar and the shared components are
in [UI.md](UI.md); the three shapes (view, edit, act) are in `FRONTEND-RULES.md`, Data.

## In the shell

- **A runner is a third kind of workload** in the left panel's list, beside VMs and
  containers: the type filter gains **Runners**, the header a **New Runner** button, and
  a runner is searched, sorted and moved between sections as the other two are. Runs
  are not in the list: they are on their runner's page.
- **A runner's row**: its icon, the one picked or the default, green while one of its
  runs is on and grey otherwise; its name, with a pill "N running" while runs are on;
  the shortened image under it. Its hover action is **Run**, which opens the Run dialog
  (below). "Running first" sorts a runner with a run on among the running.
- **The top bar's Running pill** counts the runs that are on, after the VMs and the
  containers, as a third icon and number; its tooltip names the three counts
  ("1 VM · 4 containers · 2 runs").
- **URLs**: `/runner/:name` is the runner's page; `/runner/:name/run/:run/:tab?` a run's
  page (`tab` ∈ `overview`, `logs`; default `overview`); `/create/runner` the New runner
  form.

## The runner's page

- **Header**: the runner's icon and name, and "N runs on" or "No run on". One action,
  **Run**. A "More" menu holds Change icon, Update image and Delete.
- **Figures**, the card titled "Right now" ([UI.md](UI.md#workload-pages), Layout): how
  many runs are on, and the last run that ended, by its name and outcome.
- **Groups**, in the order below, each a card.

| Group | Shows | Changed by | Request |
|---|---|---|---|
| **Runs** | A table of every run Wisp holds, newest first: its name with its label under it, its state or outcome, when it started, how long it lasted, and its address while it is on. Under the table, how many ended runs are kept | A row opens the run's page. On a row, as an icon: Stop for a run that is on | The run routes |
| **Image** | The image, and the digest the library holds for it | Update: pull it again, or move to another image, typed or picked with Browse | `POST …/image-update` |
| **Environment** | Each variable; a secret shows as "Secret" | Add, Edit, Remove | `PATCH` `{ envPatch }` |
| **Folders** | Each folder: its name, its path in the container, and "Kept" or "Not kept" | Add, Edit, Remove | `PATCH` `{ folders }`, the whole list |
| **Limits** | CPU per run, memory per run, the stop's grace period, how many ended runs are kept | Edit | `PATCH` `{ cpuLimit, memoryLimitMiB, stopGraceSeconds, keepRuns }` |
| **Network** | The bridge | Edit | `PATCH` `{ network }` |
| **Advanced** | The command | Edit | `PATCH` `{ command }` |

- **Everything can be changed while runs are on**: an edit reaches later runs only, and
  each form says so.
- **A run's state in the table**: "Starting", "Running" or "Stopping" for a run that is
  on; "Exited 0", "Exited 1" (red when not 0), "Stopped", "Killed", "Failed to start"
  or "Interrupted" for one that ended.
- **Delete** asks first and names what goes: the runner, its runs that are on, and the
  records, logs and kept folders of the others.
- **Removing a folder** deletes nothing: the runs that had it keep theirs.

## The Run dialog

Opened by Run, on the page and on the row. Every field is optional:

- **Label**, a line of text.
- **Input**, one line for each of the runner's folders, by its name. A folder takes
  one **archive**, a `.tar.gz` of its content picked from this machine, and any number
  of **files**, each put at the folder's top under its own name. What is picked is
  listed under the folder with its size, and can be removed. A folder's files are sent
  after its archive, so a file replaces the archive's file of that name. A runner with
  no folders has no such field.
- **Variables** for this run, as names and values, with a line saying that they are
  stored and shown with the run.

**Start** sends the start. While an input uploads, the dialog shows how much is sent and
stays open. When the server answers, it closes and the run's page opens. A refusal
shows in the dialog, which stays open.

## A run's page

- **Header**: the runner's name, as a link back to its page, then the run's name; its
  label beside it; its state or outcome. Tabs: Overview and Logs. One action, **Stop**,
  while the run is on. A "More" menu holds Kill while the run is on.
- **Figures**, while the run is on, as its stats stream and its record carry them: the
  address, the name on the LAN and how long it has been on, then CPU and memory, laid
  out as a container's are ([UI-CONTAINER.md](UI-CONTAINER.md), The page). Once it has
  ended the card says how it ended.
- **Groups**, in the order below. None has an Edit: nothing of a run changes after its
  start.

| Group | Shows |
|---|---|
| **Run** | State, outcome and exit code; when it started and ended, and how long it lasted; the label; for a run that failed to start, the error |
| **Usage** (once ended) | CPU time, the most memory held, and how many processes were killed for memory, in red when not 0. Left out when Wisp did not see the end |
| **Folders** | Each folder: its name, its path, and "Kept", "Not kept" or, once the run has ended, "Deleted" for one that was not kept. Once the run has ended, each kept folder has **Download**, which saves its archive, and says when it was last fetched |
| **Started from** | The image and its digest, the command, the limits, the variables the start gave, and the parts of the input, each by its name and size |
| **Network** | The address, the MAC, the bridge and the name on the LAN |

- **A stop asks nothing** and shows "Stopping" until the run ends. Kill asks first.
- **The Logs tab** is a container's ([UI-CONTAINER.md](UI-CONTAINER.md#logs)) without
  the run picker: the run's log, followed while the run is on, with the filter, Clear,
  Mark, Download and Auto-scroll.
- **The page follows the run**: its state, its address and its figures change as they
  happen, with no reload.
- **A run that is gone**, removed by the retention while its page is open or never
  there, shows the gone page ("No run named `x`") with a way back to its runner; a
  runner that is gone, "No runner named `x`" ([UI.md](UI.md), View Switching).

## New runner

One form, its own page: the name and the image, typed or picked with Browse from the
image library's OCI images. Create makes the runner and opens its page, where the rest
is set before its first run.

## States and phones

As on every workload page ([UI.md](UI.md#workload-pages)). On a phone the Runs table is
a list: each run's name, label and state on one line, its start and length under it.
