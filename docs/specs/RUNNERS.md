# Runners

A runner is a container image run on demand, to its end, any number of times. The runner
is the definition; each start makes a **run**, which gets a fresh root filesystem, its
own address on the LAN and its own folders, and leaves a record, a log and the folders
the runner keeps. Nothing is reserved between runs.

## Principles

- **A runner never runs itself.** It has no autostart, no restart policy and no
  schedule: only a start makes a run, and nothing starts a run again.
- **Every run is clean.** A run shares nothing with another run of its runner and
  carries nothing over from the one before: no folder of the host is kept between runs.
- **Runs are independent.** Several runs of one runner can be on at once. Wisp sets no
  cap on how many: the limits are per run.
- **Wisp keeps recent history, not an archive.** A run's record, log and kept folders
  stay for a while after it ends ([Retention](#retention)); whoever needs them longer
  fetches them.
- **A run is a container's process.** What it runs with is what a container runs with
  ([CONTAINERS.md → OCI Runtime Spec](CONTAINERS.md#oci-runtime-spec),
  [Networking](CONTAINERS-NETWORK.md#networking), the resolver), except where this spec says otherwise.
- **A run has one user.** Its process runs as the Wisp deploy user, never as root, and
  cannot become another user: a setuid program or `sudo` in the image has no effect.

## The runner

A runner's directory is `/var/lib/wisp/runners/<name>/`, owner-only as a container's is,
and `runner.json` in it is the runner's record:

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `name` | string | (required) | The runner's name, by the [name rules](CONTAINERS.md#name-validation) of a container and at most 40 characters, so that a run's name on the LAN fits a DNS name. A runner is not renamed |
| `image` | string | (required) | OCI image reference, stored and resolved as a container's ([CONTAINERS-IMAGES.md → Image Management](CONTAINERS-IMAGES.md#image-management)) |
| `command` | string[] \| null | null | The process argv; `null` runs the image's own |
| `env` | object | `{}` | Environment variables of every run, in a container's shape, secret values write-only |
| `cpuLimit` | number \| null | null | CPU limit of one run, in cores |
| `memoryLimitMiB` | number \| null | null | Memory limit of one run, in MiB. A run uses no swap, with or without a limit, as a container does: the limit is one on RAM, and a process past it is killed for memory |
| `network.interface` | string | the default bridge | The host bridge a run is attached to |
| `folders` | array | `[]` | The folders a run has ([Folders](#folders)) |
| `stopGraceSeconds` | integer ≥ 1 | 10 | How long a stopped run has to end by itself before it is killed |
| `keepRuns` | integer ≥ 1 | 20 | How many ended runs are kept ([Retention](#retention)) |
| `iconId` | string \| omitted | omitted | Optional UI icon |
| `createdAt` | string | (auto) | ISO 8601 creation time |

- A runner has no mounts of its own, no devices, no services and no backups: its
  folders are the only host folders a run sees.
- **An edit reaches later runs only.** A run uses the runner as it was when it started,
  and its record says what that was.

## Folders

A folder is how files get into a run and out of it. The runner lists them, and every
run gets its own copy of each: empty, or filled by what the start sent. Files go in by
folder and by file, and come out the same way: a start's parts
([A run](#a-run)) and a fetch ([Output](#output)) name a folder, or a file in one.

| Field | Type | Description |
|-------|------|-------------|
| `name` | string | A single path segment, unique among the runner's folders. It names the folder in what a start sends and in what a fetch asks for. Seven names are refused, which a start's part cannot carry: `constructor`, `hasOwnProperty`, `isPrototypeOf`, `propertyIsEnumerable`, `toLocaleString`, `toString`, `valueOf` |
| `containerPath` | string | Where the process sees it, an absolute path in the container, unique among the runner's folders |
| `keep` | boolean | `true`: the folder stays with the run's record when the run ends, and is its output. `false`: it is deleted when the run ends |

- **A folder is filled at the start, or starts empty.** The process may write to every
  folder, kept or not: each is this run's own copy, so it can work in place.
- **A folder hides what the image has at its path**, as a container's mount does.
- **A folder is never inside another's path.** `/workspace` and `/workspace/cache`
  together are refused when the runner is made or changed.
- **The image's working directory may be a folder, or inside one.** Inside one, Wisp
  makes it in the run's copy when the start did not send it, as the run's user: the
  process can write where it starts. A file or a link the start sent at that path, or a
  folder there or on the way that its owner cannot enter, fails the start: the run ends
  `failed`, with `RUNNER_INPUT_UNSAFE` in its record.
- **Folders only.** A single file lives in a folder.
- **A folder's archive is a `.tar.gz` of the folder's content**, in and out: its entries
  are what is in the folder (`run.json`, `src/main.c`), never the folder's own name. An
  archive is not tied to a runner: it fills whichever folder the start names.
- **An archive keeps** file modes, symbolic links and empty folders, in and out. What a
  start unpacks belongs to the run's user, whatever owner the archive names. A file
  sent by itself gets the mode `0644`.
- **An archive's entry whose name starts with `._` is left out of what a start
  unpacks**, at any depth, and is never a reason to refuse the archive: macOS's `tar`
  adds one beside each file that has extended attributes. A file really named so does
  not travel in an archive.
- A runner with no folders takes no input and leaves no output.

For example, a build that reads a spec and leaves a bundle has `spec` at `/spec`, not
kept, and `output` at `/output`, kept. A project worked on in place has `project` at
`/workspace`, kept: it goes in with the start and comes back as the output.

## A run

**Its name.** Wisp names a run when it starts: `<adjective>-<noun>` (`brave-otter`),
picked at random from two word lists of its own. A name is free when no run of that
runner that Wisp still holds has it; two runners may each have a `brave-otter`. A name
can come back once its run is gone. Runs are listed by when they started.

**What a start takes**, all optional:

- **label**: a line of text of the caller's, at most 200 characters, stored in the
  run's record and shown with the run. Nothing inside the run sees it.
- **env**: names and values added to the runner's for this run; a name the runner also
  has takes the start's value. They are stored in the run's record and shown with it, so
  a secret belongs in the runner's env.
- **input**: any number of parts, at most 100, sent with the start itself. Each part's
  name says where it goes:
  - **`<folder>`**, one of the runner's folders: the part is a `.tar.gz`, and its
    content is unpacked into that folder (its entry `src/main.c` becomes `src/main.c`
    in the folder). A leading `./` is ignored.
  - **`<folder>/<path>`** (`spec/run.json`): the part is one file, sent as it is with no
    archive around it, and put at that path in the folder. The folders on the way are
    made.

  The parts are unpacked in the order they are sent. A file or a symbolic link sent
  again at the same path replaces the one before: a file sent after its folder's
  archive replaces the archive's, and a link that is replaced is removed, never
  followed. A folder no part names starts empty.

  Every part is received and checked before anything is unpacked. Each of these
  refuses the start, with an answer that names the part: a part that names none of the
  runner's folders; a `<folder>` part that is not a `.tar.gz`; a part's path, or an
  archive's entry, that is absolute, leaves its folder, or passes through a symbolic
  link the input makes, in that part or an earlier one; a path that is a folder at one
  place of the input and a file or a symbolic link at another, whichever comes first;
  an entry that is anything but a file, a folder or a symbolic link. Nothing is ever
  written outside the run's folders, and a symbolic link is stored as a link, never
  followed.

**What the process sees.** A root filesystem prepared from the image the library holds
at that moment, and each of the run's folders at its `containerPath`. What must outlive
the run goes to a kept folder. Its hostname is the run's name (`brave-otter`), without
the runner's. Its standard output and error go to the run's log, which can be read
while the run is on. The log is kept whole, neither capped nor rotated, and the process
cannot change what it has already written to it.

**On the network.** While it is on, a run has a MAC no other run has, a DHCP lease on
the runner's bridge and a name on the LAN: `<runner>-<run>.local`
(`bench-build-brave-otter.local`). The record carries the address from the moment the
state is `running`, and it is what a caller should use: the name is published
best-effort, as a container's is.

**The MAC comes from a pool**, so that the LAN's router sees a few addresses that stay,
not a new one for every run:

- The pool is the host's, shared by every runner. Its addresses are fixed for a host:
  the same ones after a restart or an update of Wisp.
- A run takes the first address of the pool that no run that is on holds, and gives it
  back when it ends. The pool has as many addresses as the most runs that were ever on
  at once: one run at a time uses one address for ever.
- A run asks for its lease under its pool address, not under its own name, so an
  address of the pool tends to get the same IP again.
- **An address is a run's only while the run is on.** The next run to take the same
  pool address most likely has the same IP: a caller that holds a run's address checks
  the record before it trusts who answers.

**Its states.**

| State | Meaning |
|-------|---------|
| `starting` | The folders are being filled, the image prepared, the network set up |
| `running` | The process runs |
| `ended` | The process is gone, for one of the outcomes below |

| Outcome | Meaning |
|---------|---------|
| `exited` | The process ended by itself; the record has its exit code |
| `stopped` | Stopped through Wisp: SIGTERM, then SIGKILL after the `stopGraceSeconds` the runner had at the run's start |
| `killed` | Killed through Wisp: SIGKILL |
| `failed` | The start failed after the run was named; the record has the error |
| `interrupted` | The run was on when the host went down, or its end was not seen; the exit code is unknown |

- **What refuses a start makes no run**: a runner that is not there, a body that fails
  its schema, a part that is refused. They answer the start with their error, and no
  name is taken.
- **Wisp sets no time limit on a run.** A run that must not outlast a time is stopped by
  its own process, or by whoever started it.
- **A restart of Wisp leaves a run on**, as it leaves a container. When Wisp starts,
  every run recorded as on whose process is gone is ended: `exited` with its exit code
  when containerd still holds it, `interrupted` otherwise. No run is started again.

**When a run ends**, whatever the outcome: its root filesystem, its network namespace
and its lease are removed, its name is withdrawn, and its folders that are not kept are
deleted. Its record, its log and its kept folders stay: after a stop, a kill or a host
that went down too, the kept folders are there as the run left them.

**What the run's user could not read is opened once, at the end.** Before the record
says `ended`, each file in a kept folder that its owner could not read gains the
owner's read bit, and each folder its owner could not list or enter gains those two
(a file left `000` becomes `400`, a folder `000` becomes `500`). Nothing else of a kept
folder changes, and from then on no fetch writes to it.

## The record of a run

A run's directory is `/var/lib/wisp/runners/<name>/runs/<run>/`:

```
runs/<run>/
  run.json        # the record
  run.log         # standard output and error
  folders/<name>/ # one per folder; those not kept, until the run ends
```

`run.json`:

| Field | Type | Description |
|-------|------|-------------|
| `name` | string | The run's name |
| `label` | string \| null | The label the start gave |
| `state` | string | `starting`, `running` or `ended` |
| `outcome` | string \| null | Set when `ended` (above) |
| `exitCode` | integer \| null | The process's exit status, when known |
| `error` | object \| null | The error body of a `failed` start |
| `startedAt` | string | ISO 8601, when the start was accepted |
| `endedAt` | string \| null | ISO 8601, when the run ended |
| `stopRequestedAt` | string \| null | ISO 8601, when a stop was asked; a run that is on with this set is stopping |
| `image`, `imageDigest` | string | The image the run started from, and its digest in the library then |
| `command`, `cpuLimit`, `memoryLimitMiB`, `stopGraceSeconds` | | The runner's values at the start |
| `folders` | array | The runner's folders at the start: `name`, `containerPath`, `keep`, and `fetchedAt`: ISO 8601, when a kept folder's archive was last fetched whole; `null` when never, and for a folder that is not kept |
| `env` | object | The names and values the start gave (the runner's own are not copied) |
| `input` | array | The parts the start sent, in the order sent, each `{ name, sizeBytes }`: where it went (`seed`, `spec/run.json`) and its size as it was sent. Empty with none |
| `network` | `{ interface, mac, ip, ip6 }` | The run's bridge and addresses; `ip` and `ip6` are kept after the end, as what it had |
| `mdnsHostname` | string \| null | The name it is published under, while it is on |
| `usage` | `{ cpuSeconds, memoryPeakBytes, oomKills }` \| null | What the run used, read when it ended: CPU time, the most memory it held, and how many of its processes the kernel killed for memory. `null` while it is on and when the end was not seen |

## Output

- The output is the run's kept folders, as they were when the run ended, with the
  modes opened then ([A run](#a-run)).
- **It is fetched by folder or by file**, once the run has ended. While the run is on a
  fetch is refused.
  - **A kept folder**, as its archive: what a start takes for a folder, so a folder of
    an output can be sent as the input of another run. A symbolic link is archived as a
    link, never followed. A kept folder with nothing in it gives an empty archive.
  - **One file of a kept folder**, by its path in the folder (`record/run.json`), as it
    is. A path that names a folder or a symbolic link, or that passes through a link,
    names no file.
- There is no archive of the whole output: a run with two kept folders is fetched in
  two.
- It can be fetched any number of times, until the run is removed, and fetches of one
  run do not wait for each other.
- Wisp sets no limit on a folder's size nor on what a run writes into its root
  filesystem: both are on the host's disk. Each part a start sends has the limit of
  every upload, 50 GiB. Kept folders are stored once per kept run.

## Retention

- **The newest `keepRuns` ended runs of a runner are kept.** At every start of a run,
  each older ended run is removed: its record, its log and its kept folders together.
- A run that is on is never removed, and does not count.
- **Whether an output was fetched changes nothing**: a caller that must not lose one
  sets `keepRuns` above what it starts between two collections, and reads each kept
  folder's `fetchedAt`.
- **No run is deleted by a caller.** A run leaves by this rule, or with its runner.
- Lowering `keepRuns` takes effect at the next start.

## Deleting a runner

Deleting a runner kills every run of it that is on, then removes the runner's directory
with every record, log and kept folder, and its place in a section. It is the only way
a runner's history is removed at once.

## What a runner is not

- **Not a container that is kept.** Nothing of a run can be changed after its start,
  and a run cannot be started again: a new start is a new run.
- **Not in the backups.** A runner's definition and its runs are in no backup.
