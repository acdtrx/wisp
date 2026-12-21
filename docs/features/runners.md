# Runners

Agreed with the user on 2026-12-21. The first of two features: this one builds runners
and their runs behind the REST API, the `wisp` CLI and MCP; `runners-ui.md` then builds
their pages.

## What it is for

A container is kept: it is defined once, started, and holds its place until it is
deleted. Some work is not like that: a build, a benchmark, an agent set loose on a copy
of a project. It runs once to its end, it must start clean every time, several of it
may run at once, and what matters afterwards is how it ended and what it left.

A runner is an image defined once and run on demand, any number of times. Each run gets
a fresh root filesystem, its own address, and folders filled from an archive sent with
the start; it leaves a record, a log and the folders the runner keeps.

## The specs it adds and changes

Written by the design session with this file, and agreed with it:

- `specs/RUNNERS.md` (new): what a runner and a run are.
- `specs/API-RUNNERS.md` (new): the routes, but `GET …/runs/:run/stats`, which is
  `runners-ui.md`'s.
- `specs/CLI.md`: the `runners` group. `specs/MCP.md`: `get_runner`, `get_run`,
  `get_run_logs`, `start_run`, `stop_run`.
- `specs/API.md`: the job kinds and the subject type `runner`, the `runners` topic, the
  `changes` kind `runner`. `specs/API-HOST.md`: `runners` in the overview.
- `specs/AUTH.md`: the `agent` scope's Runners row, and what stays `admin`.
- `ARCHITECTURE.md`: `/var/lib/wisp/runners/`.

The builder edits none of these. It reports each sentence its work makes untrue, with
file and line. `README.md` and `CHANGELOG.md` are the builder's.

**The one exception: `specs/ERROR-HANDLING.md`.** `npm run check` holds its code table in
step with the code, so these rows, agreed here, are added by the builder in the commit
that first throws each code:

| Code | Status | Meaning |
|------|--------|---------|
| `RUNNER_NOT_FOUND` | 404 | No runner by that name |
| `RUNNER_RUN_NOT_FOUND` | 404 | The runner holds no run by that name |
| `RUNNER_EXISTS` | 409 | A runner by that name exists |
| `RUNNER_BUSY` | 409 | A job runs on the runner (its create, its image update, its delete); the detail names it |
| `RUNNER_RUN_NOT_ON` | 409 | A stop or a kill of a run that has ended |
| `RUNNER_RUN_STILL_ON` | 409 | The output of a run that has not ended was asked for |
| `RUNNER_INPUT_INVALID` | 422 | The input is not a `.tar.gz` that can be read |
| `RUNNER_INPUT_UNSAFE` | 422 | The input holds an entry with an absolute path, a path that leaves its folder, or a kind that is not allowed; the detail names it |
| `RUNNER_INPUT_FOLDER_UNKNOWN` | 422 | The input holds an entry at its top level that is not one of the runner's folders; the detail names it |

## Decisions

- **A kind of its own, not a container with a flag.** A container is one thing that is
  kept; a runner is a definition with many runs. They share the image library, the OCI
  spec, the network setup and the log format, and nothing of their records.
- **A start and a stop are not background jobs.** A run's record is where its progress
  and its failure are; a job beside it would say the same thing twice.
- **One user in a run**, the Wisp deploy user, with no way to become another.
- **Folders, not a read of the root filesystem.** What goes in and what comes out are
  folders the runner names, mounted from the run's own directory. Wisp runs
  unprivileged and never reads a run's root filesystem.
- **`.tar.gz` both ways**, with one shape: folder names at the top level.
- **A pool of MAC addresses**, so that the LAN's router does not get a new client for
  every run.

## Open points for the builder, before anything is built

Check each on tini and report before building if it is not so: the specs assume it.

1. **A run's usage can be read once its process has ended**: CPU time, the most memory
   held and the count of out-of-memory kills, from the run's cgroup or from containerd,
   before the task is removed.
2. **A run can ask for its DHCP lease under its pool address**, not under a name of its
   own, with what `wisp-cni` takes today (`add <container> <bridge> <mac>`). The
   identity it presents must not be one another Wisp host on the LAN would present
   (`BACKLOG.md`, "Two containers of the same name on two Wisp hosts get the same
   address"). If the helper's contract has to change, send that back with a
   recommendation: it is a change to `specs/DEPLOYMENT.md`.
3. **containerd still holds a run's exit status after a restart of Wisp**, for a run
   that ended while Wisp was down.

## Verification

- Unit tests for what is decided before containerd is called: the name rules, the
  folder list's rules, a run's name, the checks of an input archive, the pool's choice
  of an address, the retention's choice of what to remove, the routes' refusals and
  scopes.
- Manager paths on tini (`CODING-RULES.md` §14), with throwaway runners and images
  only, removed when the builder is done.

## Milestones

### 1. A runner runs to its end

- On tini, `wisp runners create hello --image <a small image> -- sh -c 'echo hi; exit 3'`
  ends its job `done`; `wisp runners show hello` prints the runner with no runs.
- `wisp runners run hello --follow` prints a two-word run name and the line `hi`, and
  ends with exit code 1; `wisp runners show hello <run>` then prints state `ended`,
  outcome `exited`, exit code 3, the image's digest, and both times.
- `POST /api/runners/hello/runs` answers **201** `{ name }`; with
  `{ "label": "x", "env": { "A": "b" } }` the run's record carries both, and the process
  sees `A=b` and no label.
- Three starts of a runner whose command sleeps are on at once: three names, three
  addresses, each answering a ping from the host; `<runner>-<run>.local` resolves to the
  run's address while it is on, and the hostname inside a run is the run's name.
- The log stream of a run that is on sends its lines as they are written and, after the
  last one, `{ type: "end", outcome, exitCode }`, then closes; `GET …/log` downloads the
  whole log.
- One run at a time, five times over, uses one MAC; two at once use two; the MACs are
  the same after a restart of Wisp.
- A `read` token lists runners and reads a run's record and log, and is refused a
  start with **403** `SCOPE_INSUFFICIENT`; an `agent` token starts one, and is refused
  `network` in a create.
- The `runners` topic of `GET /api/events` carries the list, and changes when a run
  starts and when it ends.

### 2. Folders in and out

- A runner with the folders `spec` at `/spec`, not kept, and `output` at `/output`,
  kept, started with an archive holding `spec/run.json`: the process reads
  `/spec/run.json`, writes into `/spec` and into `/output`, and finds `/output` empty at
  its start.
- Once the run has ended, `GET …/output` answers a `.tar.gz` holding `output/` with
  what the run wrote and no `spec/`; the run's record then has `outputFetchedAt`. The
  same request while the run is on answers **409** `RUNNER_RUN_STILL_ON`.
- A file mode, a symbolic link and an empty folder sent in a kept folder come back as
  they were in the fetched archive.
- An archive with a top-level file, with a folder the runner does not have, with an
  entry `../x`, with an absolute path, and with a device entry each answer **422** with
  the code `API-RUNNERS.md` gives, and no run is made: the runner's run list is
  unchanged.
- A file that is not a `.tar.gz` answers **422** `RUNNER_INPUT_INVALID`; two file
  parts and a stalled body answer as a container's mount uploads do.
- `wisp runners run <name> --folder spec=<a local folder>` fills `/spec` from that
  folder; `wisp runners output <name> <run> --to - | tar tz` lists the kept folders.
- An output fetched from one run and sent as the input of another of the same runner
  starts it.
- After the run has ended its directory on the host holds `folders/output/` and no
  `folders/spec/`, and nothing was written outside the run's directory.

### 3. A run is stopped, ends and is kept

- `wisp runners stop <name> <run>` on a run that traps SIGTERM and exits within the
  grace period ends it with outcome `stopped` and its exit code; on one that ignores
  SIGTERM, with `--stop-grace 5`, the run ends about 5 s later, outcome `stopped`.
  While it waits, the record has `stopRequestedAt`.
- `--kill` ends a run at once, outcome `killed`, also while a stop waits. A stop or a
  kill of an ended run answers **409** `RUNNER_RUN_NOT_ON`.
- A run with a kept folder that is stopped, and one that is killed, still give their
  output.
- A run whose image has no such command ends as `failed`, with the error in its
  record, and its start answered **201**.
- A restart of `wisp.service` while a run is on leaves it on, and its log stream
  carries on afterwards. A run that exits while Wisp is down is `exited` with its code
  once Wisp is back. After a restart of the host, a run that was on is `interrupted`,
  with no exit code and its kept folders as they were.
- An ended run's record has `usage`: a run that burns CPU for 5 s shows about 5
  `cpuSeconds`; one that allocates 200 MiB shows at least that as `memoryPeakBytes`;
  one whose child is killed for memory under a 64 MiB limit shows `oomKills` of 1 or
  more.
- With `keepRuns` 2, after four runs have ended and a fifth is started, the runner
  holds the two newest ended runs and the one that is on; the directories of the
  others are gone.
- `DELETE /api/runners/<name>` with an `admin` token kills its runs that are on and
  removes its directory; with an `agent` token it answers **403**. While its job runs,
  a start answers **409** `RUNNER_BUSY`.

### 4. An agent sees and starts runs

- `wisp overview` and MCP `get_deployment_overview` list each runner with its runs that
  are on and their addresses.
- MCP `start_run` returns `{ name }`; `get_run` then gives the run's record, and
  `get_run_logs` the last lines of its log; `stop_run` ends it, and with `kill: true`
  kills it.
- `get_runner` gives the runner with secret env values masked and its runs.
- With a `read` token `start_run` and `stop_run` fail with `SCOPE_INSUFFICIENT`.
- `wisp runners update <name>` pulls the image again as a job, and the next run's
  record carries the new digest; a run that was on keeps the old one in its record.
- `DELETE /api/containers/images` of an image a runner names is refused as for an
  image a container uses.
