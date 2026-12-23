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
`RUNNER_EXISTS` | **422:** `CONFIG_ERROR` — two folders with one name or one path, one inside another's path, or a
folder's name that is refused;
`INVALID_CONTAINER_IMAGE_REF`

*An `agent` token:* `network`. Its runner is on the default bridge.

### GET /api/runners/:name · `read`

**200:** the runner's record (`name`, `image`, `command`, `env`, `cpuLimit`,
`memoryLimitMiB`, `network`, `folders`, `stopGraceSeconds`, `keepRuns`, `iconId`,
`createdAt`), plus `imageDigest`, the digest the library holds for its image now, and
`runs`.

- `env` has a container's shape: a secret entry is `{ value: null, secret: true, isSet }`.
- `runs`: every run Wisp holds for the runner, newest first, each
  `{ name, label, state, outcome, exitCode, startedAt, endedAt, stopRequestedAt, ip }`.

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
  object, as text), both optional, then the file parts, at most 100. The text parts
  come first, and the file parts in the order they are to be unpacked.
  - **A file part's field name is where it goes**
    ([RUNNERS.md → A run](RUNNERS.md#a-run)): `<folder>` for a folder's `.tar.gz`
    (`seed`), `<folder>/<path>` for one file (`spec/run.json`). The file name a part
    carries is not read.
  - Each file part is streamed to a staging file as it arrives, with the answers of
    [a container's mount uploads](API-CONTAINERS.md#mount-backing-store-filesmountname)
    for a body that stalls and a file over 50 GiB.
  - An archive's entries named `._<name>` are left out
    ([RUNNERS.md](RUNNERS.md#folders)).

`label` is at most 200 characters. `env` is `{ KEY: "value" }`, its names by the rules
of a container's env.

**201:** `{ name }`: the run's name. The answer comes once every part is received and
checked and the run is named, before anything is unpacked: the run is then `starting`,
and what follows is in its record. A start that fails from here on is a run whose
outcome is `failed`, never an error of this request.

**409:** `RUNNER_BUSY` | **413:** `UPLOAD_TOO_LARGE` — a part over 50 GiB;
`PAYLOAD_TOO_LARGE` — more than 100 file parts | **422:** each with a `detail` that
names the part, and the entry for one in an archive: `RUNNER_INPUT_INVALID` — a
`<folder>` part that is not a `.tar.gz` that can be read; `RUNNER_INPUT_UNSAFE` — a
part's path, or an archive's entry, that is absolute, leaves its folder or passes
through a symbolic link the input makes, a path that is a folder at one place of the
input and a file or a link at another, an entry of a kind that is not allowed, or a
path or link target over 4096 bytes or with a segment over 255; `RUNNER_INPUT_FOLDER_UNKNOWN` — a part whose name starts with none of the
runner's folders | **503:** `SHUTTING_DOWN`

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
uptime }`; the three sampled figures are `null` when the run is not `running`, and `cpuPercent` on the run's first sample. The
stream ends when the run does, after one event with the state `ended`.

### GET /api/runners/:name/runs/:run/output/:folder · `agent`

Download one kept folder of the run's output ([RUNNERS.md → Output](RUNNERS.md#output)),
as its archive: `application/gzip`, as an attachment named
`<runner>-<run>-<folder>.tar.gz`, made as it is sent. When the whole archive was sent,
the folder's `fetchedAt` is set in the run's record.

**404:** `RUNNER_OUTPUT_NOT_FOUND` — the run has no kept folder by that name | **409:**
`RUNNER_RUN_STILL_ON` — the run has not ended

### GET /api/runners/:name/runs/:run/output/:folder/* · `agent`

Download one file of a kept folder, the rest of the URL being its path in the folder
(`…/output/record/sessions/1.json`): `application/octet-stream` with its
`Content-Length`, as an attachment under the file's own name. It sets no `fetchedAt`.

**400:** `VALIDATION_FAILED` — a path with an empty segment, `.` or `..` | **404:**
`RUNNER_OUTPUT_NOT_FOUND` — no kept folder by that name, or no file at that path:
nothing is there, or a folder, or a symbolic link, or the path passes through a link |
**409:** `RUNNER_RUN_STILL_ON`

Both are `agent`, not `read`: a folder can hold what a `read` token must not see, as a
mount's content can. There is no route for the whole output.

## What other routes gain

- **[`GET /api/overview`](API-HOST.md#get-apioverview--read)** gains `runners`: each
  runner's `name` and `image`, and `runsOn`, its runs that are on, each
  `{ name, label, state, startedAt, ip, mdnsHostname }`.
- **[`GET /api/jobs`](API.md#get-apijobs--read)** gains the kinds `runner-create`,
  `runner-image-update` and `runner-delete`, and the subject type `runner`.
- **[`GET /api/events`](API.md#get-apievents--read)** gains the `runners` topic, and the
  `changes` topic the kind `runner`.
- **Deleting an image** counts a runner that names it as a container that uses it.
