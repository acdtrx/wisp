# API

What every route shares. A route's level, params, query, body and answers are in its own
options and schemas (`backend/src/routes/`). What a schema does not show is in the area
files: [AUTH.md](AUTH.md), [API-HOST.md](API-HOST.md), [API-VMS.md](API-VMS.md),
[API-CONTAINERS.md](API-CONTAINERS.md), [API-RUNNERS.md](API-RUNNERS.md),
[BACKUPS.md](BACKUPS.md), [IMAGE-LIBRARY.md](IMAGE-LIBRARY.md),
[API-WORKSPACE.md](API-WORKSPACE.md) and [CLI.md](CLI.md).

## Requests

- REST is under `/api/`, WebSockets under `/ws/`, MCP at `/mcp` ([MCP.md](MCP.md)).
- Each route declares who may call it. The levels, the session cookie with its CSRF
  header, and the bearer tokens: [AUTH.md](AUTH.md).
- Every error, on every channel, is the one [error
  body](ERROR-HANDLING.md#the-error-body). Input is held to the route's schema, and an
  unknown key is refused ([ERROR-HANDLING.md](ERROR-HANDLING.md#request-validation)).
- A request that carries `Wisp-Cli-Version` with another version than this Wisp's is
  refused with `CLI_VERSION_MISMATCH`, on every route but the `public` ones
  ([CLI.md](CLI.md#version-check)). One without the header is not checked.
- **A route answers within 45 s**, the web client's limit on a REST call, body included.
  An operation that can take longer is a [job route](#job-routes). An upload has no total
  limit, only one on going quiet.

## Command responses

A state-changing request answers with an ack, never its result:

- **`204`** for an instant command.
- **`201 { id }`** for a create that assigns the new record's id.
- **`202`** with the job's ack for a [job route](#job-routes).

The new state reaches every client through the [events stream](#events-stream-sse). These
answer with their result: a request that changes no state, a secret shown once (a new API
token), the login, and MCP, which has no stream.

## Background jobs

A job runs on the server to its end, whether or not a client follows it. Routes, MCP tools
and Wisp's own schedules start jobs through one starter, into one in-memory store: a
restart of the backend forgets them. The kinds are in `shared/wireNames.js`, and the
workload type each one holds in `backend/src/lib/jobs/jobSubjectKinds.js`.

- **The ack** is `{ jobId, kind, title, subject }`: the fields of the job's row that never
  change. A client takes the kind and the subject from it.
- **The subject** is the workload a job acts on, `{ type, name }`, or `null`. A job that
  creates a workload has the new name as its subject. A workload is busy while a running
  job has it as its subject; a title is for people, and no code compares it.
- **A job holds its subject's operation lock** from before its checks until just before
  its last event, so an action taken on that event is not refused as busy. A VM's stop
  gives the lock back earlier ([BACKUPS.md](BACKUPS.md#per-vm-operation-lock),
  [CONTAINERS-LIFECYCLE.md](CONTAINERS-LIFECYCLE.md#per-container-operation-lock),
  [API-RUNNERS.md](API-RUNNERS.md#shared-by-every-route-here)).
- **A refusal is an answer.** A held lock, a missing resource or a conflict answers the
  start with its error and never becomes a failed job. The deciding test and the claim it
  protects are one step, so of two starts arriving together the second is refused.
- **Shared runs.** The OS update check, the image update check, the certificate job and a
  VM's stop are shared: a start covered by a running one (for a stop, the same VM's)
  answers that job's ack. An image check of every image covers a check of one image, not
  the reverse; image checks that do not cover each other take turns, so no image is pulled
  twice at once.
- **Jobs that may be cut.** The two update checks and the certificate job are
  interruptible: a shutdown ends them as `cancelled`, which is not a failure, and the next
  hourly check runs again. Every other job must finish, and a Wisp update waits for it
  (`UPDATE_JOBS_ACTIVE`).

### Job routes

A job route checks what it can at once and answers those refusals with their usual status.
It then starts the job and answers **202** with the ack. The job's `done` event carries
the result, and its `error` event the code a synchronous route would have answered. Each
area file says what its jobs' results are. The MCP tools that start jobs return the same
ack.

### GET /api/jobs · `read`

Every job, newest first, a finished one for 5 minutes after its end. The same list is the
`jobs` topic.

### GET /api/jobs/:jobId/progress · `read`

A job's events as SSE. An unknown or expired job is `JOB_NOT_FOUND`.

- A progress event has a `step`, with `percent` and `detail` where they apply, and its
  kind's own fields. Progress counted in bytes is sent once per whole percent.
- A stream opened late gets the latest event of each step so far, then the live ones.
  Consecutive events of one step replace each other in the replay.
- The last event is `{ step: "done", result }`, `{ step: "error", error, detail }` or `{
  step: "cancelled" }`. The server ends the stream after it, for a job already finished
  too, and a client does not reconnect.

## Events stream (SSE)

### GET /api/events · `read`

The one always-on stream. It carries every feed the UI follows continuously, as `{ topic,
data }` frames; the topics are in `shared/wireNames.js`. A new always-on feed is a new
topic, never a new endpoint, because a browser allows six plain-HTTP connections per
origin and each open stream holds one. What only one view needs (a workload's stats and
logs, disks, USB, a job's progress) has a stream of its own while that view is open.

- Every connect gets each topic's current state, then a frame at each change. Only `stats`
  runs on a timer, every 5 s.
- A frame is the topic's whole current state. `vms`, `containers`, `runners`, `sections`,
  `home` and `jobs` carry what the matching GET answers; `discovery` carries the sorted
  list of peers ([DISCOVERY.md](DISCOVERY.md)). `changes` alone carries a reference.
- `home` is sent again on every change it is derived from: the VM and container lists, any
  container's config, the home page's own record and the host's certificate.
- `jobs` is sent when the list changes, never for a job's progress.
- A topic whose data could not be gathered sends the error body as its `data`, and the
  stream and its other topics go on
  ([ERROR-HANDLING.md](ERROR-HANDLING.md#stream-error-frames)).

#### `changes` topic payload

`{ kind, id }`: a reference to a saved record that no other topic carries in full. A
client showing that record GETs it again, and any other ignores the frame. `id` is there
only for a kind that has one. The module that saved the change announces it, not the
route.

| `kind` | `id` | What to read again |
|--------|------|--------------------|
| `all` | — | Every record shown: the frame of each connect, since anything may have changed while the stream was down |
| `vm` | name | `GET /api/vms/:name` and what its page reads (cloud-init, USB devices) |
| `container` | name | `GET /api/containers/:name` and what its page reads (mounts, files, services, runs) |
| `runner` | name | `GET /api/runners/:name` and the run shown |
| `settings` | — | `GET /api/settings` |
| `host-mounts` | — | `GET /api/host/mounts` and its `status` |
| `network-bridges` | — | `GET /api/host/network-bridges` |
| `library` | — | `GET /api/library` |
| `images` | — | `GET /api/containers/images` |
| `tokens` | — | `GET /api/auth/tokens` |
| `certificate` | — | `GET /api/settings/certificate` |
| `wisp-update` | — | `GET /api/updates/status` |

#### `backups` topic payload

The last backup attempt of each workload ([BACKUPS.md](BACKUPS.md#backup-attempt-status)),
sent after every attempt and every backup delete or prune. A client also takes the frame
as its cue to read the backup lists again.

#### `stats` topic payload

The host's figures. `buildPayload` in `backend/src/lib/hostStatsSnapshot.js` states the
fields, and [HOST-MONITORING.md](HOST-MONITORING.md) what each measures.

- The running VMs and their allocation are `null` when libvirt could not be asked, and the
  running containers when containerd could not: never a guessed 0.
- The CPU percentages, the power and the disk and network rates are `null` in the first
  frame after Wisp's start and in the first after a pause in watching, and where a counter
  could not be read.
- `pendingUpdates` is the last OS check that succeeded. **While `updatesLastChecked` is
  `null` none has, and its 0 means "not known"**, not "up to date".
- `certificateFailed` is `true` while the last attempt to get or renew the host's
  certificate failed ([CERTIFICATES.md](CERTIFICATES.md#renewal)).

## WebSockets

The two consoles, `/ws/console/:name/vnc` and `/ws/container-console/:name`, both
`session` routes: [CONSOLE.md](CONSOLE.md).
