# API — Containers

The routes of containers, their mounts, services, logs, images and app config. The routes,
their access levels, bodies and answers are the schemas' (`routes/containers.js`), with
two exceptions: an `appConfig` is each app's own ([CUSTOM-APPS.md](CUSTOM-APPS.md)), and
what a value must be beyond its type is in [CONTAINERS-CONFIG.md](CONTAINERS-CONFIG.md).
The codes are [ERROR-HANDLING.md](ERROR-HANDLING.md#codes)'s; command responses, jobs and
the events stream are [API.md](API.md)'s. This file holds what those do not show.

## Shared by every route here

- **Every command takes the container's [operation
  lock](CONTAINERS-LIFECYCLE.md#per-container-operation-lock)**, and answers
  `CONTAINER_BUSY` while another holds it.
- A change to a container is announced on the `changes` topic under its name, the new one
  after a rename. Its state, and the badges of the list, arrive on the `containers` topic.
- **An `agent` token** is refused the body keys a route declares beside its level
  (`agentRefuses`; `npm run route-access` prints them). Two more refusals depend on what
  is stored: an app's fields other than those it marks agent-writable, and a change to a
  mount that is on a host mount. All are `SCOPE_INSUFFICIENT`, before anything is written
  ([AUTH.md](AUTH.md#the-agent-scope)).
- **An app container** refuses the changes its app makes itself: which, and with what
  code, is in [CUSTOM-APPS.md](CUSTOM-APPS.md).

## Creating

- **`POST /api/containers`** makes a container and leaves it stopped, on the default
  bridge with Local DNS on, to be set up with a `PATCH` before its start. `app` makes an
  app container ([CUSTOM-APPS.md](CUSTOM-APPS.md)); without `appConfig` it gets the app's
  default. An `appConfig` the app refuses ends the job, not the request. The result is `{
  name }`.
- Its progress is `validating`, `pulling` (again every few seconds, with the time so far),
  `pulled`, `creating`, `created`. `using-local` takes the place of the two pull steps
  when containerd holds the image under the exact name sent. `created` is not the end: an
  app's files are still to be written, and a failure there removes the container.
- **`POST /api/containers/deploy`** is a create, a configuration update, the mounts and a
  start as one job, for a caller that cannot follow several requests: the CLI's
  `containers create` and MCP's `deploy_container`. It makes plain containers only. A
  `secretEnv` value is stored as a secret; a name that is empty, or given twice, is
  refused. The env and the mounts are checked before the job starts. The container is
  started unless `start` is `false`. When a step after the create fails, the container
  stays, stopped, and the error says so. The result is the container's detail.

## Reading

- **A secret is never in an answer.** What stands in its place:
  [CONTAINERS-CONFIG.md](CONTAINERS-CONFIG.md#secrets), and for an app's config
  [CUSTOM-APPS.md](CUSTOM-APPS.md).
- In a detail, `pid` is `null` unless the container runs or is paused, and `uptime` is
  `null` unless it runs; neither is a 0. `mdnsHostname` is there while Wisp publishes the
  name.
- **A broken container's row in the list** has its name, the state `broken` and `error`,
  the reason its record cannot be read. Its detail is that error, `PARSE_ERROR` for a
  damaged record and `INTERNAL_ERROR` for one that cannot be opened, and the one command
  that works on it is `DELETE /api/containers/:name`
  ([CONTAINERS.md](CONTAINERS.md#lists-and-state)).
- The list carries what the sidebar and the Backups page show. A container's section is
  not in it: that is `GET /api/sections`.
- **`GET …/mounts/usage`** measures each mount when asked, which can take seconds.
  `source` is `local`, `storage`, `tmpfs`, or `missing` for a host mount that is no longer
  configured; the last two have no size. `partial: true` marks a size that is too low,
  because something could not be read or the walk ran out of its 20 s.

## Changing the configuration

### PATCH /api/containers/:name

- **Any subset of the fields**, and what is left out stays. `network` is merged with what
  is stored; `mounts` and `devices` replace the whole list.
- **`name`** renames the container, before the other fields are applied
  ([CONTAINERS-LIFECYCLE.md](CONTAINERS-LIFECYCLE.md#rename)).
- **`image`** is stored as a create stores it
  ([CONTAINERS-IMAGES.md](CONTAINERS-IMAGES.md#image-management)).
- **`envPatch`** is a delta by variable name: `{ value?, secret? }` sets, `null` removes,
  and what an entry leaves out is kept. A new secret needs a value. A rename is the old
  name as `null` and the new one with its value.
- **`mounts`** drops every mount it does not name ([what becomes of its
  data](CONTAINERS-CONFIG.md#mounts)). The mount routes below change one at a time.
- **`mountRenames`**, beside `mounts`, is `{ "<old>": "<new>" }`: which entries of the
  list are a current mount under a new name. The new name is one no current mount has, so
  a swap takes two saves; the type stays the same; and a Local mount's new name has
  nothing left under it in `files/`.
- **`appConfig`** stands alone: with any other key it is `VALIDATION_FAILED`. It is the
  app's whole config, from an `agent` token only the keys to replace. What the save does
  to a running app, `APP_RELOAD_FAILED` included:
  [CUSTOM-APPS.md](CUSTOM-APPS.md#live-reload).
- Which changes set `pendingRestart`:
  [CONTAINERS-CONFIG.md](CONTAINERS-CONFIG.md#changes-that-need-a-restart). The restart
  policy applies from the next exit.

### POST /api/containers/:name/eject

Makes an app container a plain one, for good ([CUSTOM-APPS.md](CUSTOM-APPS.md#eject)). A
plain container is left as it is.

## Lifecycle

What each command does is in [CONTAINERS-LIFECYCLE.md](CONTAINERS-LIFECYCLE.md).

- **`start`, `stop`, `restart` and `DELETE`** are jobs with the result `{ name }`; a
  stop's adds `restartCancelled`, `true` when all it did was cancel a scheduled restart.
- **`kill`** answers at once. One that cuts a stop short answers before the process is
  dead, and the end arrives on the `containers` topic. In the moment before a stop has
  begun its wait, a kill can still be `CONTAINER_BUSY`.
- **`DELETE` with `deleteFiles=false`** keeps the mounts' data
  ([CONTAINERS-LIFECYCLE.md](CONTAINERS-LIFECYCLE.md#delete)).
- **`image-update`** pulls the container's image again, or moves it to the `image` sent,
  and restarts it when it runs, as one job; the CLI's `containers update` and MCP's
  `update_container_image` are the same. When the pull fails and the image is here, the
  one here is used. The result is `{ name, image, restarted, applied, note }`, `image` as
  it is stored.

## Images

### GET /api/containers/images

- `size` is what the image's layers take compressed, for this host's platform. `updated`
  is when its digest last changed here.
- **`usedBy`** is every container and runner that keeps the image from being deleted, and
  `null` when Wisp cannot tell.
- The list is announced on the `changes` topic (`images`), also when a container or a
  runner starts or stops using one.

### Changing images

- **`DELETE /api/containers/images?ref=`** takes a name exactly as the list gives it. It
  is a job, because containerd collects its garbage before it answers. The result is `{
  ref }`.
- **`POST /api/containers/images/upload`** takes an archive as [an upload](#uploads), then
  imports it as a job ([CONTAINERS-IMAGES.md](CONTAINERS-IMAGES.md#uploaded-images)). The
  result is `{ images: [{ name, digest }] }`, by the names they are stored under. A
  refused archive leaves nothing behind.
- **`POST /api/containers/images/check-updates`** checks every image, or the one in `ref`,
  as a job shared with the hourly check. For each image it sends `checking` (`ref`,
  `index`, `total`), then `unchanged`, `updated` (`oldDigest`, `newDigest`) or `skipped`
  (with the error body of the reason); at the end `flagged-container` (`name`) for each
  container with an update. The result is `{ checked, updated, flaggedContainers,
  lastCheckedAt }`.

## Stats, runs and logs

### GET /api/containers/:name/stats

An SSE stream of `{ state, pid, uptime, cpuPercent, memoryUsageMiB, memoryLimitMiB,
mdnsHostname, ip }`, every `intervalMs`.

- `cpuPercent`, `memoryUsageMiB` and `uptime` are `null` unless the container runs, and
  `cpuPercent` on the first sample too, and on the first after a pause in watching,
  being a rate between two. It is a percentage of one core and stops at 100.
  `memoryLimitMiB` is 0 without a limit.
- The address and the local name come after the start, so a client takes them from here,
  not from the detail it read earlier.
- A sample that fails is an error frame, and the stream goes on.

### GET /api/containers/:name/logs

An SSE stream of one run: `{ type: "history", lines, runId }` with the last 500 lines,
then `{ type: "line", line }` for each new one, every line once and in order.

- `runId` picks the run, by default the newest. A container that never ran gets one empty
  history with `runId: null`.
- The stream of a run that has ended stays open and silent, and does not go on to the next
  run.
- `GET …/runs` lists the runs that are kept, newest first; `endedAt` and `exitCode` are
  `null` for the current one. `GET …/runs/:runId/log` downloads one whole.
- A run that does not exist is `CONTAINER_RUN_NOT_FOUND`. A container that does not exist
  has an empty list and an empty history.

## Mounts

What a mount is, and what becomes of its data:
[CONTAINERS-CONFIG.md](CONTAINERS-CONFIG.md#mounts). What `secret` does, and what taking
it off does: [the same file](CONTAINERS-CONFIG.md#secrets).

- **The mount routes** add, change and remove one mount by its `name`. A new file mount is
  empty until its content is sent. Removing one is a job; the result is `{ requiresRestart
  }`.
- **`GET …/content`** reads a file mount as text. A secret one is `CONTAINER_MOUNT_SECRET`
  for every caller.
- **`PUT …/content`** and **`POST …/file`** replace a file's content in place, so a
  running container sees it without a restart. Both work on a secret mount, and an empty
  `content` clears one.
- **`POST …/file`** takes a file of up to 1 GiB; a larger one is `UPLOAD_TOO_LARGE`. The
  upload is written into the mount's file before the answer, and the limit keeps that
  short. The page refuses a larger file before it sends it.
- **`POST …/zip`** replaces what is in a Local folder with the archive's content. The
  archive is received and its paths are checked before the job starts and before the
  folder is emptied. The folder itself stays, so a running container sees the new content.
  The result is `{ name, mount }`.
- **`POST …/init`** empties a Local mount's file or folder, or makes it when it is
  missing. A save and a start make a missing one by themselves. A Storage mount is
  `CONTAINER_MOUNT_TYPE_MISMATCH`.
- **`DELETE …/data`** is a job that deletes a Local mount's data and keeps the mount. A
  Storage mount's data is not touched. The result is `{ name, mount }`.
- After an `init` of a folder, or a `DELETE …/data`, a running container stays on what was
  removed until its next start.

### Uploads

What the file, zip and image uploads share:

- The body is multipart with one file part; other fields are ignored. None is
  `UPLOAD_NO_FILE`, a second one `BAD_MULTIPART_TOO_MANY_FILES`, one past the limit
  `UPLOAD_TOO_LARGE`.
- The file is staged first, so an upload that is refused or cut leaves what was there
  untouched.
- An upload has no time limit, but one that sends nothing for a minute is dropped.

## Services

The service routes add, change and remove one mDNS service by its port, at once on a
running container. A port is not changed: remove the service and add another. Adding and
changing need Local DNS on (`CONTAINER_LOCAL_DNS_DISABLED`).
