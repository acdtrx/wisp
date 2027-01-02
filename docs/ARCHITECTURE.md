# Architecture

> The system's parts and what flows between them, one level above the code: how it runs,
> where state lives, the subsystems and their boundaries. It names a technology only to
> describe the shape.

```text
  browser ──REST /api──▶ routes ──▶ app glue ──▶ vmManager ────DBus──▶ libvirt ──▶ QEMU/KVM
     │ ▲   ──WS /ws────▶ consoles ──TCP / exec──▶   │
     │ │                               │       ──▶ containerManager ──gRPC──▶ containerd
     │ │                               │       ──▶ containerApps, runners ──▶ containerManager
     │ │                               │       ──▶ host · storage · networking · mdns
     │ └──SSE /api/events◀── topics ◀── manager and module events
  agents ──/mcp──▶ mcp tools ──▶ the same facades and glue as the routes
  wisp CLI ──REST /api, with a token──▶ routes
```

## Run shape

- A **single Node process** (`wisp.service`) on the host it manages, beside libvirt and
  containerd. It serves the API, the streams, the consoles, the background work and the
  built client.
- API and stream routes live under `/api`, console WebSockets under `/ws`, the MCP
  endpoint at `/mcp`; every other path serves the client. In development the Vite dev
  server serves the client and proxies `/api` and `/ws`.
- **The start runs in one order** (`main()` in `backend/src/index.js`): the environment
  file, the state migrations, the strict checks of the stored config, the managers, the
  app, the boot work, and the port last. systemd is told that Wisp is ready once it
  listens. A failed migration, check or port ends the process. A libvirt, a containerd or
  a mount that cannot be reached is logged, and the start goes on without it.
- **A module that loads reads no stored state and opens no connection**: the start calls
  what does, so nothing sees state the migrations have not reached.
- On SIGTERM no new job starts, what starts jobs on its own stops, the jobs that may be
  cut are cut, the streams end, and the process exits within a bounded time. Containers,
  VMs and runs stay on. An unhandled rejection or exception is logged and ends the
  process.
- **The `wisp` CLI is a second program**, run on another machine. It uses the REST API
  with a token and shares no code with the backend, which serves its binaries
  ([`specs/CLI.md`](specs/CLI.md)).
- **The updater is a systemd unit of its own**, so an update can stop Wisp and put the
  previous release back ([`specs/UPDATES.md`](specs/UPDATES.md)).

## State

Persistent state lives in these places. Write runtime state nowhere else.

- **`config/`** in the install folder, kept by every update: the settings and API token
  hashes (`wisp-config.json`), the password's hash, the browser sessions, the host's
  certificate, the ledger of migrations, the last backup attempts, and the optional
  `runtime.env`.
- **libvirt's domain definitions**: a VM's configuration is its domain XML, with Wisp's own
  settings in its metadata.
- **`/var/lib/wisp/`**, below. Mounted shares and drives appear under `/mnt/wisp/`.
- **containerd's own store**: the container images. An uploaded one (`localhost/`) has no
  other copy.
- **netplan's files** in `/etc/netplan/`: the host's bridge and the VLAN bridges, which
  have no record in Wisp.

```
/var/lib/wisp/
├── images/                 # the image library: ISOs and disk images
├── vms/<name>/             # disks, first boot setup and its ISO, UEFI variables
├── containers/<name>/
│   ├── container.json      # the container's record
│   ├── files/              # what its Local mounts hold
│   └── runs/               # a log and a record for each start
├── runners/<name>/
│   ├── runner.json         # the runner's record
│   └── runs/<run>/         # one run: its record, its log, its folders
├── backups/                # the local backup destination
└── updates/                # a downloaded release, on its way in
```

- **The records are the source of truth** for a container and a runner: what containerd
  holds of them is only what runs.
- **A secret lives in the record of what uses it**, in a file only its owner reads, and is
  write-only through the API: a read answers that it is set, and an edit without it keeps
  it.
- Every record is written whole and atomically, one record to a file.
- State migrations (`backend/migrations/`) bring what an earlier release wrote to the
  current shape, at the start and only there.

## Events

There is no central bus: each subsystem publishes its own events through its facade, and
the stream to the client subscribes like any other consumer.

- **A state event** says that a list or a state is different. A consumer subscribes, then
  reads the state itself, so that it misses nothing. Only a container's network event
  replays what it last said to a new subscriber.
- **A change cue** says that a record was written: read it again. It fires at every write,
  can come twice for one change, and never replays. A change made outside Wisp to a VM's
  definition sends none.
- **A one-shot event** says that something happened: a VM stopped, a container's network
  namespace went. The recovery of avahi's stuck names acts on these two. One that nobody
  heard is lost.
- **Mechanism is decoupled from trigger.** A background or maintenance mechanism is a
  function that boot, a schedule, an event or a person can call; each run is logged with
  what triggered it and its result.
- **Managers are configured, never reaching out**: `lib/managerBootstrap.js` hands each its
  paths, callbacks and logger.

## Transport

- **One SSE stream for each tab, `/api/events`**, carries everything the app always needs,
  as topics (`shared/wireNames.js`; [`specs/API.md`](specs/API.md), Events stream). A
  browser allows six connections to a plain-HTTP server across all its tabs, so a new
  feed is a new topic.
- **A topic's frame is its whole current state**, sent at connect and at each change,
  and `stats` every 5 s. The `changes` topic alone carries references: a view that shows
  the named record reads it again, and at each connect it reads all it shows.
- **What one view needs is a scoped stream**, open while the view is on screen: a
  workload's figures and logs, disks, USB devices, a job's progress. Live data is never
  polled; the one poll waits for the server a self-update brings back.
- **A stream that goes quiet is reopened**, with backoff, and when the page or the network
  comes back. A refusal from Wisp ends it, and a lost session leads to sign-in.
- **A command never answers with the new state**, which arrives through the stream. A long
  one is a job: it answers once the work has started, naming the job to follow. An instant
  one answers when it is done, with no body or with the new record's id. Mounting a share
  or a drive and checking for a new Wisp do their work before they answer
  ([`specs/API.md`](specs/API.md), Command responses).
- **Consoles are WebSockets**: a VM's bridges to QEMU's VNC port on loopback, a container's
  to a shell in it. The session cookie signs them in.

## The client

- The URL is the source of truth for the view and its tab.
- **Server state reaches a view in three ways**: a store that mirrors a topic; a record,
  read once for all the views that show it and again when it changes (`useRecord`); and a
  scoped stream. Three reads stand outside these: the login page's SSO status, a console's
  check that the server is there, and the wait for a self-update.
- A service worker (`frontend/public/sw.js`) keeps the app's shell, so that Wisp opened
  from a phone's home screen with the server out of reach says so. API answers and streams
  never pass through it.

## Repo layout

- `backend/` — the server: `src/routes/`, `src/lib/`, `migrations/`, and in `scripts/` the
  privileged helpers and the updater.
- `frontend/src/` — `api/` (requests and streams), `store/`, `components/` by domain,
  `apps/` (the settings pages of container apps), `pages/`, `hooks/`, `lib/`, `utils/`.
- `shared/` — the names both sides use on the wire, and nothing else.
- `cli/` — the CLI, one Go module, with the two scripts that install it.
- `scripts/` — install, setup, deploy, release and the checks. `systemd/`, `config/` — unit
  templates and config examples.

## Boundaries

`npm run check-fences` holds these import rules (its header lists each):

- A backend subsystem is a folder in `src/lib/`, used through its `index.js` where it has
  one, with `linux/` and `darwin/` implementations where the platform matters. Wisp's own
  orchestration, the app glue, lies flat in `src/lib/`. The import graph has no cycle.
- One subsystem speaks to each external system: `vmManager` to libvirt,
  `containerManager` to containerd, `mdns` to avahi, `outbound` to any HTTP server.
- **`vmManager` and `containerManager` import nothing of Wisp's glue**: beyond their own
  files, only `lib/base/` and the `storage`, `networking` and `mdns` facades.
- `host`, `networking`, `mdns` and `storage` import only each other's facades, `lib/base/`
  and the shared error factory.
- `lib/base/` imports nothing of Wisp's, and every module may import it: the change
  emitter, the runner of privileged helpers, the atomic write, the read of a record with
  what a broken one is, and the rule for the sample a rate is since.
- No route takes a workload's lock.

No check holds these:

- The two managers hold what is generic to libvirt and containerd, so that each can be
  taken out and used elsewhere. What is Wisp's (first boot setup, sections, which names are
  published, apps) is glue. Each has its own error factory, validators and path helpers:
  those pairs stay two.
- Add to `lib/base/` only what every kind of module needs.
- **A command that changes a workload is one function** in `lib/vmOperations.js`,
  `lib/containerOperations.js` or `lib/runnerOperations.js`, with its lock and what follows
  from it. Routes, MCP tools and the scheduler call that function.
- **Check a host path that comes from a request or a backup with `lib/paths.js`** before a
  manager opens it: the managers have no view of which paths are allowed.
- A change to a VM edits the elements already in its domain XML, so that what Wisp does
  not know of stays.

## Subsystems

- `vmManager` — VMs ([`specs/VM-MANAGEMENT.md`](specs/VM-MANAGEMENT.md)).
- `containerManager` — containers and images, in containerd's `wisp` namespace; each
  container is a port on a host bridge with its own LAN address
  ([`specs/CONTAINERS.md`](specs/CONTAINERS.md)).
- `containerApps` — turns an app's settings into a container
  ([`specs/CUSTOM-APPS.md`](specs/CUSTOM-APPS.md)).
- `runners` — images run on demand, to their end: the records, the runs, their files and
  their retention ([`specs/RUNNERS.md`](specs/RUNNERS.md)).
- `host` — hardware, live figures, USB, power, OS updates
  ([`specs/HOST-MONITORING.md`](specs/HOST-MONITORING.md)).
- `storage` — disk images, drives and shares, and their mounts
  ([`specs/STORAGE.md`](specs/STORAGE.md)).
- `networking` — the host's bridges and VLAN bridges
  ([`specs/API-HOST.md`](specs/API-HOST.md), VLAN bridges).
- `mdns` — `.local` names: publishing and browsing through avahi, and the DNS forwarder
  that answers containers ([`specs/CONTAINERS-NETWORK.md`](specs/CONTAINERS-NETWORK.md),
  Local DNS).
- `library` — the image library's files ([`specs/IMAGE-LIBRARY.md`](specs/IMAGE-LIBRARY.md)).
- `downloads` — images fetched into the library, from a URL or a source Wisp knows.
- `certificates` — a certificate for a domain, from the authority and Cloudflare's DNS
  ([`specs/CERTIFICATES.md`](specs/CERTIFICATES.md)).
- `outbound` — two fetches: `ssrfSafeFetch` for a URL from user input or a public source,
  `fetchOperatorEndpoint` for the OIDC issuer.
- `jobs` — every background job, whatever starts it, and its lock.
- `mcp` — the MCP tools, secrets masked ([`specs/MCP.md`](specs/MCP.md)).
- App glue — the workload operations; auth and API tokens; settings; first boot setup;
  backups and their schedule; the update checks; containers' `.local` names; the home page;
  discovery of other Wisps; self-update; the host's certificate and its delivery to apps.
