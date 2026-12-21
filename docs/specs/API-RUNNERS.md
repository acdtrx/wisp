# API — Runners

Runners and their runs. What a runner and a run are: [RUNNERS.md](RUNNERS.md). Shared
contracts (access levels, errors, command responses, jobs, the events stream):
[API.md](API.md).

## Shared by every route here

- **Names.** A `:name` that breaks a runner's [name rules](RUNNERS.md#the-runner), and a
  `:run` that is not two lowercase words joined by a hyphen, answer **400**
  `VALIDATION_FAILED`. A runner that is not there is **404** `RUNNER_NOT_FOUND`; a run
  that is not there, **404** `RUNNER_RUN_NOT_FOUND`.
- **Jobs on a runner.** Creating a runner, updating its image and deleting it are
  [jobs](API.md#job-routes) whose `subject` is `{ "type": "runner", "name" }`. While one
  runs, every other command on that runner, a start of a run included, answers **409**
  `RUNNER_BUSY`, the message naming the job.
- **Starts never wait for each other.** Two starts of one runner arriving together make
  two runs.
- **An `agent` token** may do everything here but delete a runner and choose its bridge
  ([AUTH.md → The `agent` scope](AUTH.md#the-agent-scope)). A route's entry ends with a
  line *An `agent` token:* where it takes less from one.
- **containerd down** answers **503** `NO_CONTAINERD` on the routes that need it: the
  create, the image update, the delete, a start, a stop and a kill.

## Runners

### GET /api/runners · `read`

**200:** `[{ name, type: "runner", image, iconId, runsOn, lastRun }]`

- `runsOn`: how many of its runs are on.
- `lastRun`: its newest run, `{ name, label, state, outcome, exitCode, startedAt,
  endedAt }`, or `null` when it has none.

The same array is the `runners` topic of [`GET /api/events`](API.md#get-apievents--read),
pushed when a runner is created, edited or deleted and when a run changes state.

### POST /api/runners · `agent`

Create a runner: a job (kind `runner-create`, `title` `Create <name>`) that pulls the
image when the library does not hold it, as a container's create does.

**Body:** `{ name, image, command?, env?, cpuLimit?, memoryLimitMiB?, network?,
folders?, stopGraceSeconds?, keepRuns?, iconId? }`, each as
[RUNNERS.md → The runner](RUNNERS.md#the-runner) defines it. `env` is
`{ KEY: { value, secret? } }`.

**202:** `{ jobId, kind, title, subject }`; `done` result: `{ name }` | **409:**
`RUNNER_EXISTS` | **422:** `CONFIG_ERROR` — two folders with one name or one path;
`INVALID_CONTAINER_IMAGE_REF`

*An `agent` token:* `network`. Its runner is on the default bridge.

### GET /api/runners/:name · `read`

**200:** the runner's record (`name`, `image`, `command`, `env`, `cpuLimit`,
`memoryLimitMiB`, `network`, `folders`, `stopGraceSeconds`, `keepRuns`, `iconId`,
`createdAt`), plus `imageDigest`, the digest the library holds for its image now, and
`runs`.

- `env` has a container's shape: a secret entry is `{ value: null, secret: true, isSet }`.
- `runs`: every run Wisp holds for the runner, newest first, each
  `{ name, label, state, outcome, exitCode, startedAt, endedAt, stopRequestedAt, ip,
  hasOutput }`. `hasOutput` is true when the run has a kept folder, so that its output
  is more than an empty archive.

A change to the runner or to one of its runs is announced on the
[`changes`](API.md#changes-topic-payload) topic as `{ kind: "runner", id: <name> }`.

### PATCH /api/runners/:name · `agent`

**Body:** any of `command`, `cpuLimit`, `memoryLimitMiB`, `network`, `folders`,
`stopGraceSeconds`, `keepRuns`, `iconId`, `envPatch`.

- `folders` replaces the whole list.
- `envPatch` works as a container's does
  ([API-CONTAINERS.md](API-CONTAINERS.md#patch-apicontainersname--agent)).
- `name` and `image` are refused as unknown keys: a runner is not renamed, and its
  image changes through the image update below, which pulls it.

**204** | **409:** `RUNNER_BUSY` | **422:** `CONFIG_ERROR`

*An `agent` token:* `network`.

### POST /api/runners/:name/image-update · `agent`

Pull the runner's image again, or move the runner to another image: a job (kind
`runner-image-update`). Runs that are on keep the image they started from.

**Body:** `{ image? }`: the ref to move to; without it the current one is pulled again.
A `localhost/` ref is not pulled.

**202:** `{ jobId, kind, title, subject }`; `done` result: `{ name, image, imageDigest }`
| **409:** `RUNNER_BUSY`

### DELETE /api/runners/:name · `admin`

Delete the runner with its runs ([RUNNERS.md → Deleting a runner](RUNNERS.md#deleting-a-runner)):
a job (kind `runner-delete`).

**202:** `{ jobId, kind, title, subject }`; `done` result: `{ name }` | **409:**
`RUNNER_BUSY`

## Runs

### POST /api/runners/:name/runs · `agent`

Start a run. The body is one of two:

- **JSON**, for a start with no input: `{ label?, env? }`. No body at all starts a run
  with neither.
- **Multipart**, for a start with an input: the text parts `label` and `env` (a JSON
  object, as text), both optional, then one file part, the `.tar.gz`. The parts come in
  that order. The file is streamed to a staging file as it arrives, with the answers of
  [a container's mount uploads](API-CONTAINERS.md#mount-backing-store-filesmountname)
  for a second file part, a body that stalls and a file over 50 GiB. Entries named
  `._<name>` are left out ([RUNNERS.md](RUNNERS.md#folders)).

`label` is at most 200 characters. `env` is `{ KEY: "value" }`, its names by the rules
of a container's env.

**201:** `{ name }`: the run's name. The answer comes once the input is received and
checked and the run is named, before anything is unpacked: the run is then `starting`,
and what follows is in its record. A start that fails from here on is a run whose
outcome is `failed`, never an error of this request.

**409:** `RUNNER_BUSY` | **413:** `UPLOAD_TOO_LARGE` | **422:** `RUNNER_INPUT_INVALID` — not a `.tar.gz` that can be
read; `RUNNER_INPUT_UNSAFE` — an entry with an absolute path, a path that leaves its
folder, a kind that is not allowed, or a path or link target over 4096 bytes or with a
segment over 255, `detail` naming it;
`RUNNER_INPUT_FOLDER_UNKNOWN` — an entry at the top level that is not one of the
runner's folders, `detail` naming it | **503:** `SHUTTING_DOWN`

### GET /api/runners/:name/runs/:run · `read`

**200:** the run's record ([RUNNERS.md → The record of a run](RUNNERS.md#the-record-of-a-run)),
plus `runner`, the runner's name, and `logSizeBytes`.

### POST /api/runners/:name/runs/:run/stop · `agent`

Ask the run to stop: SIGTERM now, SIGKILL after the run's `stopGraceSeconds` if it is
still on. The answer comes once the signal is sent; the end is in the run's record. A
stop of a run that is already stopping changes nothing and answers the same.

**204** | **409:** `RUNNER_RUN_NOT_ON` — the run has ended | **503:** `SHUTTING_DOWN`

### POST /api/runners/:name/runs/:run/kill · `agent`

SIGKILL, now. A kill of a run that is stopping ends its wait, and the outcome is
`killed`.

**204** | **409:** `RUNNER_RUN_NOT_ON` | **503:** `SHUTTING_DOWN`

### GET /api/runners/:name/runs/:run/logs · `read`

SSE stream of the run's log, as a container's
([API-CONTAINERS.md](API-CONTAINERS.md#get-apicontainersnamelogs--read)): first
`{ type: "history", lines }`, the last 500 complete lines, then `{ type: "line", line }`
for each new one, every line once and in order.

**The stream ends with the run.** After the run's last line comes
`{ type: "end", outcome, exitCode }`, and the server ends the response. A stream opened
on a run that has ended gets the history, then `end`. A client that waits for a run to
end follows this stream.

### GET /api/runners/:name/runs/:run/log · `read`

Download the whole log, as it is at that moment: `text/plain; charset=utf-8`, as an
attachment named `<runner>-<run>.log`.

### GET /api/runners/:name/runs/:run/stats · `read`

SSE stream of the run's live figures, as a container's
([API-CONTAINERS.md](API-CONTAINERS.md#get-apicontainersnamestats--read)), with the same
`intervalMs`. **Event data:** `{ state, cpuPercent, memoryUsageMiB, memoryLimitMiB,
uptime }`; the three sampled figures are `null` when the run is not `running`. The
stream ends when the run does, after one event with the state `ended`.

### GET /api/runners/:name/runs/:run/output · `agent`

Download the run's output ([RUNNERS.md → Output](RUNNERS.md#output)):
`application/gzip`, as an attachment named `<runner>-<run>.tar.gz`, made as it is sent.
When the whole archive was sent, the run's `outputFetchedAt` is set.

**409:** `RUNNER_RUN_STILL_ON` — the run has not ended

It is `agent`, not `read`: a folder can hold what a `read` token must not see, as a
mount's content can.

## What other routes gain

- **[`GET /api/overview`](API-HOST.md#get-apioverview--read)** gains `runners`: each
  runner's `name` and `image`, and `runsOn`, its runs that are on, each
  `{ name, label, state, startedAt, ip, mdnsHostname }`.
- **[`GET /api/jobs`](API.md#get-apijobs--read)** gains the kinds `runner-create`,
  `runner-image-update` and `runner-delete`, and the subject type `runner`.
- **[`GET /api/events`](API.md#get-apievents--read)** gains the `runners` topic, and the
  `changes` topic the kind `runner`.
- **Deleting an image** counts a runner that names it as a container that uses it.
