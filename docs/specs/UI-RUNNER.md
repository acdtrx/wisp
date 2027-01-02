# UI: the runner pages

A runner's page and a run's page, and how each thing on them is changed. What a runner and
a run are: [RUNNERS.md](RUNNERS.md). A runner's row in the left panel, the URLs, and what
every workload page shares are in [UI.md](UI.md); the three shapes (view, edit, act) are
in [FRONTEND-RULES.md](../FRONTEND-RULES.md), Data.

## The runner's page

- The header says how many runs are on and has one action, **Run**; its menu holds the
  icon, the image update and the delete.
- The figures are how many runs are on and the last run to end, by its end and not its
  start: a long run can end after a later one.
- The groups are Runs, Image, Environment, Folders, Limits, Network and Advanced (the
  command), in that order.
- **Runs** lists every run Wisp holds, newest first, with its label, its state or outcome,
  its start, its length, and its address while it is on. A row opens the run's page and
  stops a run that is on. A failed start and an exit code that is not 0 show in red.
- **Everything can be changed while runs are on**, and each form says that the change
  reaches the next run.
- Removing a folder deletes nothing: the runs that had it keep theirs.
- Delete asks first, and names what goes: the runs that are on, and the records, logs and
  kept folders.
- While a job holds the runner, its commands are off, on this page, its row and its runs'
  pages, and name the job.
- **A broken runner's page** has its name, that Wisp cannot read its record, the reason,
  what can be done (repair `runner.json` on the server, or delete the runner and make it
  again), and Delete. It has no groups and no other action.

## The Run dialog

Opened by Run, on the page and on the row. Every field is optional.

- **Label**, a line of text.
- **Input**, for each of the runner's folders: one archive, and any number of files put at
  the folder's top under their own names. The files are sent after the archive, so a file
  replaces the archive's of that name. When the folders cannot be read, the run can still
  be started without an input.
- **Variables** for this run, with a line saying that they are stored and shown with it.

While an input uploads the dialog shows how much is sent and stays open. Once the run is
named it closes and the run's page opens; a refusal shows in the dialog.

## A run's page

- The header links back to the runner and has one action, **Stop**, while the run is on;
  its menu holds **Kill**, off once the run has ended. A stop asks nothing and shows
  "Stopping" until the run ends. Kill asks first.
- The figures are a container's while the run is on ([UI-CONTAINER.md](UI-CONTAINER.md));
  once it has ended, how it ended and after how long.
- The groups are Run, Usage, Folders, Started from and Network. None has an Edit: nothing
  of a run changes after its start. Usage is there once the run has ended, and left out
  when its record has none: the run failed, was stopped or was killed before its process
  started, or Wisp did not see the end.
- **Folders** gives each kept folder its Download once the run has ended, and says when it
  was last fetched.
- **The Logs tab** is a container's without the run picker: it is followed while the run
  is on, and says how the run ended.
- The page follows the run with no reload.
- A run that is not there, removed by the retention while its page was open or never
  there, shows the gone page with a way back to its runner; a runner that is not there,
  the runner's gone page.

## New runner

One form, its own page: the name and the image. Create makes the runner and opens its
page, where the rest is set before its first run.

## On a phone

The Runs table is a list: each run's name, label and state on one line, its start and
length under it.
