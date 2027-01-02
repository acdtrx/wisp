# A runner whose record cannot be read

## What is wrong today

One runner whose `runner.json` is damaged or cannot be opened fails the runner list, and
with it the left panel's runners, Home and the deployment overview (`GET /api/overview`,
MCP's `get_deployment_overview`, `wisp overview`). The removal of an image or a bridge
answers a plain internal error. The error's text can quote the file, which holds secret
env values: Node's JSON error carries a piece of what it read.

A run whose `run.json` cannot be read does the same one level down: it fails its
runner's detail, the list and the overview.

Containers had the same weakness and lost it: a container whose `container.json` cannot
be read is listed as `broken` and can only be deleted (`docs/specs/CONTAINERS.md`, Lists
and state). Runners get the same treatment.

## What it should be

The specs on this branch describe it. Read these places first:

- `docs/specs/RUNNERS.md`, The runner: the four bullets from "One runner whose
  `runner.json` cannot be read".
- `docs/specs/API-RUNNERS.md`, Runners: "A broken runner's row in the list".
- `docs/specs/API-HOST.md`, Overview: the broken row.
- `docs/specs/UI.md`, Left Panel: the runner's colour and the broken row's line.
- `docs/specs/UI-RUNNER.md`: "A broken runner's page".
- `docs/specs/ERROR-HANDLING.md`: `RUNNER_EXISTS`.

In short:

- A broken runner is listed, with the state `broken` and the reason, and every other
  runner is as it is: in the list, on the `runners` topic, in the overview, on Home.
- Its detail, an edit, an image update and a start answer the read's error: `PARSE_ERROR`
  (422) for a record that is not JSON, `INTERNAL_ERROR` (500) for one that cannot be
  opened. The reason says the line and column when the parser gives them, or the
  system's words (as "permission denied (EACCES)"), and never a piece of the file. No log line carries a piece of it
  either.
- Delete works on it as on any runner: it ends the runs that are on, and removes every
  record, log and kept folder. It cannot depend on reading `runner.json`, nor on reading
  every `run.json`.
- The routes of its runs go on working: a run's record, logs, stats, output, stop and
  kill. A run that is on goes to its end as it would have.
- A create under its name is refused with `RUNNER_EXISTS`, and the message says the
  runner exists and its record cannot be read: delete it first, or pick another name.
- The removal of an image or of a bridge is refused while a runner is broken, with a
  message that names the runner, as it is for a broken container.
- What Wisp does by itself for every runner (at its start, and any pass that reads every
  runner) passes a broken one over with a log line, and does the others. A record that
  stays broken is logged once while it lasts, not at every read.
- A record repaired by hand makes it a runner again at the next read, with no restart.
- A run whose record cannot be read is left out of every list, with a log line, once
  while it lasts. Its own routes answer the read's error, by the same two codes. It is
  removed with its runner.
- The page: a broken runner's row in the left panel is red, says "Record unreadable" and
  has no Run action; its page is the broken page the spec describes, with Delete.
  Containers have both already: one shape for both kinds is better than a second copy.
- A runner whose `runs/` folder cannot be read is broken the same way, and does not fail
  the list.
- A delete removes `runner.json` last, as a container's removes `container.json`: one
  that failed halfway is still listed, and can be run again.
- The CLI: `wisp runners list` shows a broken runner as `containers list` shows a broken
  container.

- Wisp stops following a run whose record cannot be read, whenever it finds that: at its
  start, at the run's end, or while it settles a start its restart cut. Nothing waits for
  such a run without end, so a delete of its runner always finishes or fails.
- A delete that could not end a run's process leaves everything of that run in place,
  in containerd too, so a second delete finds the run again and cannot remove the files
  under a process that is still on.

## What is not part of this

- A folder with no `runner.json` stays what it is: not a runner.
- No page work for the runs of a broken runner: its page does not list them.
- No repair from the page.

## Rules of this work

- Do not edit `docs/specs/*`, `docs/FRONTEND-RULES.md`, `docs/CODING-RULES.md` or
  `AGENTS.md`. Where what you built differs from a spec, or a spec is wrong, say so in
  your report with the file and line.
- Do not ssh anywhere, deploy, or download anything. The Linux behaviour is checked on a
  test host after your work.
- Commit each change when it works, on this branch, with a conventional subject and the
  reason. Do not push. `npm run check` must pass.
- Add one line to `CHANGELOG.md`, under Bug Fixes in the top section.
- A goal that cannot be met comes back in your report, not as a workaround.
