# MCP Endpoint

Wisp exposes a **Model Context Protocol** server at **`POST /mcp`** so coding agents (Claude Code and other MCP clients) can inspect the deployment — what runs, on which IPs and names, how apps are configured, what the host looks like — without API docs in context.

Hand-rolled, no SDK dependency — same precedent as the in-house JWT and OIDC implementations.

## Transport and protocol subset

Streamable HTTP in **stateless, single-JSON-response mode** (permitted by the MCP spec): every client message is a `POST /mcp` with a JSON-RPC 2.0 body, answered with `application/json`. There is **no SSE stream** (`GET /mcp` → 405), **no session id**, and **no server-initiated messages** — tools return snapshots, which is what agents want; a long operation returns its job id, read with `get_job`.

| Method | Behaviour |
|--------|-----------|
| `initialize` | Returns `protocolVersion: "2025-06-18"`, `capabilities: { tools: {} }`, `serverInfo` (`name: "wisp"`, current version), and an `instructions` string describing the host model, which ends by saying that the `wisp` CLI exists for work from a shell, what it does beyond these tools (a container's settings and mounts, file uploads, and images), and how to install it from this Wisp ([CLI.md](CLI.md)) |
| `notifications/*` (any message without an `id`) | Accepted with **202**, no body |
| `ping` | `{}` |
| `tools/list` | Tool catalogue **filtered to what the token's scope can call** (no pagination — the list is small) |
| `tools/call` | Runs the tool; success returns `structuredContent` (JSON) plus a stringified `text` content block; a tool failure returns `isError: true` with the [error body](ERROR-HANDLING.md#the-error-body) `{ error, detail }` (`error` the code, `detail` the message, redacted) as `structuredContent` and as the `text` block. A `read` token calling an `agent` tool fails with `SCOPE_INSUFFICIENT`. Arguments that fail the tool's `inputSchema` fail with `VALIDATION_FAILED` before the tool runs ([argument validation](#argument-validation)). An unknown tool is JSON-RPC error `-32602` |
| anything else | JSON-RPC error `-32601` |

JSON-RPC batching is rejected (`-32600`; removed from the MCP spec in 2025-06-18). Malformed JSON is rejected by Fastify's body parser before reaching the MCP layer.

## Argument validation

(settled 2026-11-20.) `tools/call` checks a call's `arguments` against the tool's own `inputSchema`, the one `tools/list` shows, with the validator the REST routes use. An argument the schema does not list is refused, and JSON is not coerced: `"5"` is not an integer, `"true"` not a boolean. A refusal is a tool error with the [error body](ERROR-HANDLING.md#the-error-body): `VALIDATION_FAILED`, the detail naming the argument (`arguments: unknown key "x"`, `arguments/lines must be <= 1000`, `arguments/name must match pattern …`). A default the schema gives fills an argument left out. The handlers keep only the checks a schema cannot say (an app's agent-writable fields, a container that does not exist or is busy).

## Authentication

`/mcp` accepts **only bearer API tokens** ([AUTH.md](AUTH.md) § API tokens). Cookies are ignored entirely, which also makes the endpoint CSRF-irrelevant. A missing or invalid token gets **401** with `WWW-Authenticate: Bearer`; invalid tokens feed the shared per-IP auth rate limit.

**Scope model:** `/mcp` is an `mcp`-level route ([AUTH.md](AUTH.md) § Route access levels) — any token scope passes the HTTP layer, because MCP is JSON-RPC over POST and the HTTP method says nothing about mutation. Instead each tool declares the scope it needs, `read` or `agent`; `tools/list` hides tools above the token's scope and `tools/call` double-checks.

**Read-token contract:** a `read` token can never recover a secret, on either surface it reaches. MCP tool output is masked (below); on the REST API a route is `read` only when its response carries no secret material — anything that could (raw mount file content) is `agent` or `admin`, and token management is `session`.

## Tools — read scope

| Tool | Input | Returns |
|------|-------|---------|
| `get_deployment_overview` | — | The body of [`GET /api/overview`](API-HOST.md#get-apioverview--read): Wisp's version, the server name, the host's identity, bridges, sections, the certificate's domain, and every container, VM and runner with its state and address, a runner with its runs that are on. Where to start; `get_container`, `get_vm` and `get_runner` give one workload in full |
| `get_container` | `{ name }` | Full container config + state with **all secrets masked** — including `metadata.app`, the masked `appConfig`, and secret file mounts reported as `secret: true` with `isSet` / `sizeBytes` only. This is how agents read app configuration generically (e.g. a Caddy container's `appConfig.hosts[]` = the exposure map); there are deliberately no app-specific tools |
| `get_container_mount_usage` | `{ name }` | Host-side disk usage of each bind mount (Local data dirs and storage-backed mounts): `{ name, containerPath, type, source, hostPath, sizeBytes, partial }` per mount. Sized on demand as the sum of file sizes (can take seconds on large data dirs); tmpfs has no host backing (`sizeBytes` null); `partial: true` flags an undercount from unreadable entries |
| `get_container_logs` | `{ name, lines?, runId? }` | Tail of a run log (newest run by default; `lines` an integer 1–1000, default 100 — one outside the range is refused, not clamped; `runId` a run id as the REST runs list gives it) |
| `get_runner` | `{ name }` | The body of [`GET /api/runners/:name`](API-RUNNERS.md#get-apirunnersname--read): the runner's settings, secrets masked, and its runs |
| `get_run` | `{ runner, run }` | The body of [`GET …/runs/:run`](API-RUNNERS.md#get-apirunnersnamerunsrun--read): the run's record |
| `get_run_logs` | `{ runner, run, lines? }` | Tail of the run's log (`lines` as for `get_container_logs`) |
| `list_images` | — | Images in the `wisp` containerd namespace, each with what uses it (`usedBy`, as `GET /api/containers/images`), containers with a newer digest available, last update-check info |
| `get_vm` | `{ name }` | The body of [`GET /api/vms/:name`](API-VMS.md#get-apivmsname--read): the VM's full config, its state, and `guestNetwork` (from the guest agent; nulls without it) |
| `get_host_stats` | — | The body of [`GET /api/host/stats`](API-HOST.md#get-apihoststats--read): one sample of the `stats` topic's payload |
| `get_host_hardware` | — | Static inventory: CPU topology, DMI, RAM modules, disks + SMART, PCI, GPUs |
| `get_job` | `{ jobId }` | Any job, whatever started it (a tool, a REST route, the scheduler, an hourly check), read from the one job store ([API.md → Background jobs](API.md#background-jobs)): `{ jobId, kind, title, subject, status, createdAt }` — the fields of a `GET /api/jobs` row — with `status` `running` (plus `progress`, the latest event), `done` (plus `result`, the job's result) or `error` (plus the error body's `error`, the code, and `detail`, the message), or `cancelled` (an update check cut by a shutdown, nothing more). A finished job is readable for 5 minutes; an unknown or expired id fails with `JOB_NOT_FOUND` |

Tool handlers call the same facades and glue as the REST routes and go through the same masking — no tool output ever contains a secret. A container or VM name in a tool's arguments is checked by the same name schema as the REST routes' ([argument validation](#argument-validation)) before any path-derived read. Each container command is the container operation the REST routes call (settled 2026-11-20), its [operation lock](CONTAINERS-LIFECYCLE.md#per-container-operation-lock) and follow-ups included — `deploy_container`'s settings are applied as a configuration update, as a `PATCH` applies them — so one that meets a running backup, restore, start or edit fails with `CONTAINER_BUSY` (the message names the running operation). There is no mount-content tool. The same token also reaches the REST API ([AUTH.md](AUTH.md) § API tokens), whose one raw-content read of mount files — `GET /api/containers/:name/mounts/:mountName/content` — is `agent`, so a `read` token cannot reach it at all; and for every caller, admin and session included, it refuses secret file mounts (403 `CONTAINER_MOUNT_SECRET`: a generic container's mount marked secret, or a file an app declares secret such as tiny-samba passwords or zot `htpasswd`; see [API-CONTAINERS.md](API-CONTAINERS.md) and [CONTAINERS-CONFIG.md § Secret file mounts](CONTAINERS-CONFIG.md#secret-file-mounts)). Non-secret files (a Caddyfile) stay readable to `agent` and `admin` tokens and to sessions.

## Tools — agent scope (mutating)

Deliberately a **subset** of the REST API: agents get deploy, image update, a container's and a VM's lifecycle, a runner's runs, and a filtered app-config surface. An `agent` token calls them, and an `admin` one. Over the REST API the same `agent` token reaches more: env edits, mounts and their content, services ([AUTH.md → The `agent` scope](AUTH.md#the-agent-scope)).

**Job-backed tools (settled 2026-11-13).** `deploy_container`, `update_container_image`, `start_container` / `stop_container` / `restart_container`, `start_vm` / `stop_vm` / `force_stop_vm` and `check_image_updates` run as server jobs, as their REST counterparts do: the tool answers its checks at once (validation, a taken name, not found, busy, already running / not running — a tool error as usual), then starts the job and returns `{ jobId, kind, title, subject }`. The agent reads it with `get_job` until its status is no longer `running`; the job's `result` is the operation's outcome, listed per tool below. A container's job holds its [operation lock](CONTAINERS-LIFECYCLE.md#per-container-operation-lock) throughout (deploy holds the new name's), and a VM's job holds the VM's as its REST route does, so a busy workload is refused at once, never as a failed job. The lifecycle jobs are the same ones the REST routes start. **Never exposed via MCP:** the host's certificate setting, container deletes, mounts, devices, `runAsRoot`, app-template creation, env edits on existing containers, every change to a VM but its start, stop, restart and force stop, host power/updates, settings, token management.

| Tool | Input | Behaviour |
|------|-------|-----------|
| `deploy_container` | `{ name, image, env?, secretEnv?, command?, restartPolicy?, autostart?, autoBackup?, localDns?, cpuLimit?, memoryLimitMiB?, start? }` | A job, the one `POST /api/containers/deploy` starts: create a generic container on the default bridge and start it (`start: false` leaves it stopped); its result is the new container (secrets masked). `secretEnv` values are stored write-only (`secret: true`) so no read token can recover them later. On start failure the container stays defined (stopped) and the error says so. `restartPolicy` (default `unless-stopped`) is enforced as in [CONTAINERS-LIFECYCLE.md → Restart policy](CONTAINERS-LIFECYCLE.md#restart-policy). |
| `update_container_image` | `{ name, image? }` | A job: pull the given ref (or re-pull the current tag), point the container at it, restart if running. The ref is stored like create and `PATCH` store it — an exact local name when containerd has one, else normalized (`nginx:1.27` → `docker.io/library/nginx:1.27`) — and the result reports that stored ref. A `localhost/` ref is not pulled: the image Wisp holds is used. Locally-imported images whose pull fails are fine when present. The whole job, pull included, holds the container's operation lock. Result `{ name, image, restarted, applied, note }`. |
| `start_container` / `stop_container` / `restart_container` | `{ name }` | Lifecycle jobs, the same the REST routes start; result `{ name }` (a stop adds `restartCancelled`). |
| `start_vm` / `stop_vm` / `force_stop_vm` | `{ name }` | Lifecycle jobs, the same the REST routes start; result `{ name }`. `stop_vm` asks the guest to shut down, and its job ends when the VM is off or fails after 5 min; `force_stop_vm` powers it off at once. |
| `restart_vm` | `{ name }` | Asks the guest to restart and answers at once with `{ name }`: no job, as nothing tells when a guest is back up. |
| `start_run` | `{ runner, label?, env? }` | Starts a run of a runner and returns `{ name }`, the run's name, at once: no job. `get_run` then tells its state, its address and how it ended. A tool call carries no file, so the run's folders start empty: a run with an input is started with the CLI or the REST API |
| `stop_run` | `{ runner, run, kill? }` | Asks the run to stop (`kill: true` kills it) and returns `{ name }` at once; `get_run` tells when it has ended |
| `update_app_config` | `{ name, appConfig }` | Patch an app container's appConfig **restricted to that app's `agentWritableAppConfigFields`** (see below). Blocked fields are rejected with an error naming the writable set; everything else is carried forward verbatim from the stored config. Runs the standard app config save ([CUSTOM-APPS.md](CUSTOM-APPS.md)): validate → regenerate derived config → live reload or `pendingRestart`. |
| `check_image_updates` | — | A job: run the digest check now over every image — the one image check kind, `container-image-update-check`, the same job the REST route and the hourly sweep start. Shared: while a check runs, from any trigger, the tool returns that job. Result `{ checked, updated, flaggedContainers, lastCheckedAt }`; `list_images` then shows which containers have updates. The container list is refreshed before the job ends, so the answer matches the UI badge. |

### Agent-writable app config

Each app module may export `agentWritableAppConfigFields` — the top-level appConfig keys `update_app_config` accepts, and a `PATCH` from an `agent` token with them ([API-CONTAINERS.md](API-CONTAINERS.md#patch-apicontainersname--agent)). The filter exists so an agent can extend an app's config without being able to break it: secrets, certificate identity, and auth settings are structurally out of reach, not just discouraged.

| App | Agent-writable | Human-only (examples) |
|-----|----------------|----------------------|
| `caddy-reverse-proxy` | `hosts` (full replacement array of `{ subdomain, target }`) | — (the domain and the certificate are the host's, out of any tool's reach: [CERTIFICATES.md](CERTIFICATES.md)) |
| `zot-registry` | — none | users/passwords, OIDC, `externalUrl`, session keys |
| `jellyfin`, `tiny-samba` | — none | everything |

The typical agent flow for exposing a freshly deployed service: `get_container` on the Caddy container → append a `{ subdomain, target }` row to `appConfig.hosts` → `update_app_config` with the full modified array → Caddy live-reloads; when the container needs a restart the result says `requiresRestart: true` instead, and the restart applies the change.

## Client registration

```bash
# Claude Code (user scope — available in every project)
claude mcp add --scope user --transport http wisp \
  https://<wisp-host>/mcp \
  --header "Authorization: Bearer wisp_agent_…"
```

Any streamable-HTTP MCP client works the same way: point it at `https://<wisp-host>/mcp` with the `Authorization` header. Create the token in **Host → App Config → API tokens** — `read` scope for inspection-only agents, `agent` to also allow the mutating tools. TLS comes from the reverse proxy in front of Wisp; on the LAN, `http://<host>:8080/mcp` works too.

## Design rules

- **No app-specific tools.** Multiple instances of an app can exist (several Caddy containers); every tool takes a container name and nothing assumes a singleton. App config is read via `get_container`'s masked `appConfig` and written only through the `agentWritableAppConfigFields` filter.
- **Subset by construction.** MCP exposes less than the REST API on purpose: no deletes, no consoles, no secrets readable or writable, no mounts/devices/root, no change to a VM but its start and stop, no host mutations. Anything an agent could break by accident stays in the UI.
- **No webhooks, no OpenAPI generation.** The MCP tool schemas are the machine-readable surface.
- **Tools answer with their result** (settled 2026-11-15). An agent has no stream to follow, so the ack-only command responses of the REST API ([API.md](API.md), Command responses) don't apply; a job-backed tool still returns `{ jobId, kind, title, subject }`, read with `get_job`.
- **Stateless on purpose.** Nothing to resume, no session table, restarts are invisible to clients.
