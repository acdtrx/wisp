# Runners in the UI

Agreed with the user on 2026-12-21. The second of two features: it follows
`runners.md`, which builds runners and their runs behind the API.

## What it is for

A runner and its runs are reached from the browser as a VM and a container are: in the
workload list, on a page of their own. The user defines a runner, starts a run with a
label and an input, watches it, reads its log, stops it and downloads what it left.

## The specs it adds and changes

Written by the design session with this file, and agreed with it:

- `specs/UI-RUNNER.md` (new): the runner's page, the Run dialog, a run's page, the New
  runner form.
- `specs/UI.md`: the Running pill, the Workloads list (the filter, New Runner, the
  runner's row), the URLs, Workload pages.
- `specs/API-RUNNERS.md`: `GET …/runs/:run/stats`. `specs/API.md` and
  `specs/HOST-MONITORING.md`: `runningRuns` in the host's stats.
- `specs/API-WORKSPACE.md`: `runner` as a kind a section holds.

The builder edits none of these. It reports each sentence its work makes untrue, with
file and line. `README.md` and `CHANGELOG.md` are the builder's.

## Verification

- Unit tests for what is decided in the client before a request is sent, and for the
  stats stream's and the sections' rules on the server.
- The pages are checked in a browser against tini (`CODING-RULES.md` §14), with
  throwaway runners only, removed when the builder is done.

## Milestones

### 1. A runner in the list and on its page

- The Workloads header has **New Runner**; its form takes a name and an image, typed or
  picked with Browse, and Create opens the new runner's page.
- The runner is a row in the list with its image under its name; the filter's
  **Runners** shows runners only; the search finds it; in Organize mode it moves to a
  section and is still there after a reload.
- Its page shows the groups Runs, Image, Environment, Folders, Limits, Network and
  Advanced, with "No run on" in the header.
- Adding a variable, a secret variable and a folder, and editing the limits, each show
  on the page when saved, with no reload; a secret shows as "Secret".
- Two folders with one name are refused in the form, which stays open with the
  server's message.
- Update image runs as a job in the jobs tray, and the Image group shows the new
  digest when it ends.
- Delete asks first, naming what goes; after it the row is gone and the page says "No
  runner named …".
- `/runner/<a name that is not there>` shows the gone page.

### 2. A run is started, watched and stopped

- Run, on the page and on the row, opens the dialog; Start with nothing filled opens
  the new run's page, which goes from "Starting" to "Running" with no reload.
- A start with a label, a variable and a `.tar.gz` shows the upload's progress, and the
  run's page then shows the label, the variable and the input's size. An archive with
  an unknown folder shows the server's refusal in the dialog, which stays open.
- While the run is on, its page shows its address with a copy button, its name on the
  LAN, how long it has been on, and CPU and memory moving; the runner's row is green
  with "1 running", and the top bar's Running pill counts the run.
- The Runs table lists the run with its label, state, start and address; with two runs
  on, both.
- Stop shows "Stopping", then "Stopped"; Kill asks first. An ended run's row and page
  show its outcome, "Exited 1" in red.
- An ended run's page shows Usage, the folders with "Kept" and "Deleted", and Download
  output, which saves `<runner>-<run>.tar.gz`; the page then says when it was fetched.
- A run that failed to start shows its error in the Run group.

### 3. A run's log, and the pages on a phone

- The Logs tab of a run that is on follows its lines; when the run ends the tab says
  how it ended and stops following.
- The filter, Clear, Mark, Download and Auto-scroll work as on a container's Logs tab.
- The Logs tab of an ended run shows its last lines.
- A run removed by the retention while its page is open shows "No run named …" with a
  link back to its runner.
- At a phone's width the runner's page and a run's page are one column with the figures
  above the groups, the Runs table is a list, and Run, Stop and Download output are
  visible without a hover.
