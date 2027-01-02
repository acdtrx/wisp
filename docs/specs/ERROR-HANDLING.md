# Error handling

One error path across the stack: code throws a coded error, one handler answers it, one
table (`backend/src/lib/errorCodes.js`) gives each code its status, and every channel
carries the same body.

## The error body

```json
{ "error": "VM_NOT_FOUND", "detail": "VM \"web\" not found" }
```

- **`error`** is the stable code, always one of the [codes](#codes). A client branches on
  it, never on the text.
- **`detail`** is the text for a person, always there: Wisp's message, then the raw cause
  when it adds something (`Failed to resize disk: qemu-img: …`), 500 characters at most.
- **The cause is redacted, the message is not.** The message is Wisp's own words and names
  what the operator needs, such as a path they typed. The cause comes from a tool or
  library, so its absolute paths become `<path>` and its UUIDs `<uuid>`. The server log
  keeps the whole error.
- **What counts as Wisp's own words is the mark an error factory puts on what it builds**,
  not the code. An error built by hand is all cause, even with a valid code.

**Every channel** carries this body:

- HTTP, with the code's status.
- A job's last event, `{ step: "error", error, detail }`.
- A stream's error frame, in place of the frame's payload.
- A failed MCP tool call, as its JSON text and its `structuredContent` ([MCP.md](MCP.md)).
  JSON-RPC's own errors keep their protocol's shape.

## Where errors come from

- **Routes throw and one handler answers.** No route builds an error body or picks a
  status. The framework's own refusals (a schema violation, a body too large, an unknown
  route) go through the same handler and get codes of Wisp's.
- An error with no code in the table is `INTERNAL_ERROR`.
- **400 is a verdict on the request's shape and 422 on what it asks**: a well-formed
  request that cannot be carried out.
- **401 is about who is asking, never about the request**: a missing or expired session,
  an unknown token, or a wrong password at login. A wrong current password, sent with a
  good session, is 422 ([AUTH.md](AUTH.md#losing-the-session)).
- **An unknown path** is `ROUTE_NOT_FOUND` under `/api`, `/ws`, `/assets/` and `/vendor/`.
  In production every other one serves the app's page. The decoded path decides, so
  `/%61pi/nope` is an API miss.
- **"Absent" is only what containerd says is absent.** A check that a name is free or an
  image is local never takes an unreachable or silent containerd for a "no": it fails with
  `NO_CONTAINERD` or `CONTAINERD_ERROR`, and nothing is written.
- `wisp-config.json` broken by hand while Wisp runs makes settings reads and writes answer
  `CONFIG_INVALID` until it is fixed.
- **A write that fails midway** (a full disk, a name already taken) fails its job or its
  request, never the process.
- A request's 5xx is logged as an error, with the whole error. Its 4xx is logged as a
  warning when it has a raw cause, and otherwise not at all. A failed job is always
  logged: a warning for a 4xx code, an error for the rest. A failed MCP call is a warning.

## Codes

Each code a client can receive, with its status. `npm run check` holds this section and
the code's table in step.

| Code | Status | Meaning |
|------|--------|---------|
| `VALIDATION_FAILED` | 400 | The request, or an MCP tool's arguments, fails its schema; the detail names the part and the field ([Request validation](#request-validation)) |
| `MALFORMED_JSON` | 400 | The JSON body is malformed or empty, or holds a forbidden `__proto__` key |
| `MALFORMED_URL` | 400 | The URL's percent-encoding is malformed |
| `MALFORMED_MULTIPART` | 400 | The multipart body was cut short, or has a forbidden field name |
| `BAD_CONTENT_LENGTH` | 400 | The body does not match its `Content-Length` |
| `BAD_REQUEST` | 400 | Another refusal of the framework's, none of the above |
| `UPLOAD_NO_FILE` | 400 | An upload request carries no file part |
| `BAD_MULTIPART_TOO_MANY_FILES` | 400 | More than one file part in a container mount upload |
| `AUTH_REQUIRED` | 401 | No session cookie, or no bearer token on `/mcp` |
| `AUTH_INVALID` | 401 | The session is invalid, expired or signed out, or the bearer token is unknown |
| `LOGIN_FAILED` | 401 | Wrong password at login |
| `SESSION_REQUIRED` | 403 | An API token on a route only a browser session may call |
| `SCOPE_INSUFFICIENT` | 403 | The token's scope is below what the route, the MCP tool or the part of the request needs |
| `CSRF_FAILED` | 403 | A state-changing request without the matching CSRF header |
| `OIDC_SESSION_ONLY` | 403 | An `oidc` key in `PATCH /api/settings`: SSO settings change only through the session route |
| `CONTAINER_MOUNT_SECRET` | 403 | Raw content of a secret file mount was asked for |
| `ROUTE_NOT_FOUND` | 404 | No route for the method and path |
| `JOB_NOT_FOUND` | 404 | No such job: it never started, or ended more than 5 minutes ago |
| `VM_NOT_FOUND` | 404 | No VM by that name |
| `BACKUP_NOT_FOUND` | 404 | No such backup |
| `CONTAINER_NOT_FOUND` | 404 | No container by that name |
| `CONTAINER_MOUNT_NOT_FOUND` | 404 | The container has no mount by that name |
| `CONTAINER_SERVICE_NOT_FOUND` | 404 | The container has no such mDNS service |
| `CONTAINER_IMAGE_NOT_FOUND` | 404 | The image is not in containerd |
| `CONTAINER_RUN_NOT_FOUND` | 404 | The container has no run by that id |
| `RUNNER_NOT_FOUND` | 404 | No runner by that name, or the one a start's input was sent to is gone |
| `RUNNER_RUN_NOT_FOUND` | 404 | The runner holds no run by that name |
| `RUNNER_OUTPUT_NOT_FOUND` | 404 | The run has no kept folder by that name, or the folder has no file at that path |
| `LIBRARY_FILE_NOT_FOUND` | 404 | The image library has no file by that name |
| `MOUNT_NOT_FOUND` | 404 | No host mount with that id |
| `NETWORK_BRIDGE_NOT_FOUND` | 404 | No managed bridge by that name |
| `SECTION_NOT_FOUND` | 404 | No sidebar section with that id |
| `HOME_NOT_FOUND` | 404 | No home-page group or tile with that id |
| `TOKEN_NOT_FOUND` | 404 | No API token with that id |
| `SSH_KEY_NOT_FOUND` | 404 | No key with that id in Wisp's list |
| `GITHUB_KEYS_NOT_FOUND` | 404 | GitHub answered 404 for that user: no such user |
| `CERTIFICATE_NOT_FOUND` | 404 | The host has no certificate setting to renew |
| `CLI_NOT_AVAILABLE` | 404 | This Wisp carries no CLI binary for the platform asked for |
| `METHOD_NOT_ALLOWED` | 405 | The path takes another method (`GET` or `DELETE /mcp`) |
| `PAYLOAD_TOO_LARGE` | 413 | The body, or the multipart parts, exceed their limit |
| `UPLOAD_TOO_LARGE` | 413 | The upload exceeds its size limit |
| `URI_TOO_LONG` | 414 | The URL or a route parameter is too long |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | A content type the route does not take |
| `VM_ALREADY_RUNNING` | 409 | The VM is on, so it cannot be started |
| `VM_NOT_RUNNING` | 409 | The VM is not running |
| `VM_NOT_PAUSED` | 409 | The VM is not paused |
| `VM_EXISTS` | 409 | A VM by that name exists |
| `VM_DIR_EXISTS` | 409 | A directory for that VM name exists on disk |
| `VM_MUST_BE_OFFLINE` | 409 | The operation needs the VM stopped |
| `VM_BUSY` | 409 | Another operation holds the VM's [operation lock](BACKUPS.md#per-vm-operation-lock); the detail names it |
| `DISK_SLOT_IN_USE` | 409 | The disk slot is taken |
| `BACKUP_EXISTS` | 409 | A backup with that timestamp exists |
| `CONTAINER_ALREADY_RUNNING` | 409 | The container is already running |
| `CONTAINER_NOT_RUNNING` | 409 | The container is not running |
| `CONTAINER_EXISTS` | 409 | A container by that name exists, a broken one included, or a folder a deleted one left |
| `CONTAINER_MUST_BE_STOPPED` | 409 | The operation needs the container stopped |
| `CONTAINER_TASK_TRANSIENT` | 409 | The container's task is between states; retry |
| `CONTAINER_BUSY` | 409 | Another operation holds the container's [operation lock](CONTAINERS-LIFECYCLE.md#per-container-operation-lock); the detail names it |
| `CONTAINER_IMAGE_IN_USE` | 409 | A container or a runner uses the image |
| `CONTAINER_SERVICE_DUPLICATE` | 409 | The container already has that mDNS service |
| `CONTAINER_LOCAL_DNS_DISABLED` | 409 | mDNS services need the container's Local DNS on |
| `RUNNER_EXISTS` | 409 | A runner by that name exists, a broken one included |
| `RUNNER_BUSY` | 409 | A job runs on the runner (its create, its image update, its delete); the detail names it |
| `RUNNER_RUN_NOT_ON` | 409 | A stop or a kill of a run that has ended |
| `RUNNER_RUN_STILL_ON` | 409 | A folder or a file of the output of a run that has not ended was asked for |
| `LIBRARY_FILE_EXISTS` | 409 | The image library has a file by that name |
| `LIBRARY_FILE_IN_USE` | 409 | VMs use the library file; the detail names them |
| `MOUNT_DUPLICATE` | 409 | A host mount with that path or id exists |
| `MOUNT_IN_USE` | 409 | Containers use the host mount; the detail names them |
| `MOUNT_NOT_MOUNTED` | 409 | The host mount is not mounted |
| `NETWORK_BRIDGE_EXISTS` | 409 | A bridge by that name exists |
| `NETWORK_BRIDGE_IN_USE` | 409 | Workloads use the bridge |
| `SECTION_DUPLICATE` | 409 | A sidebar section by that name exists |
| `HOME_DUPLICATE` | 409 | A home-page group by that name exists |
| `SSH_KEY_DUPLICATE` | 409 | The key is already in Wisp's list |
| `CLI_VERSION_MISMATCH` | 409 | The `wisp` CLI that sent the request is of another version than this Wisp |
| `UPDATE_BUSY` | 409 | An OS update check or upgrade runs, or the package manager is locked |
| `UPDATE_NOT_AVAILABLE` | 409 | No Wisp update is available to install |
| `UPDATE_JOBS_ACTIVE` | 409 | Other jobs that must finish run; the Wisp update install waits for them unless forced |
| `UPDATE_INSTALL_IN_PROGRESS` | 409 | A Wisp update install was already started |
| `INVALID_REQUEST` | 422 | The request is well-formed but its values contradict each other or the state |
| `PARSE_ERROR` | 422 | A definition or file could not be parsed |
| `CONFIG_ERROR` | 422 | The workload configuration change is invalid |
| `RESIZE_INVALID` | 422 | The new disk size is invalid (smaller than the current one) |
| `RESIZE_FAILED` | 422 | The disk resize failed |
| `CONVERT_FAILED` | 422 | The disk image conversion failed |
| `DISK_NOT_FOUND` | 422 | The VM has no disk in that slot, or the image file is missing |
| `DISK_NOT_WRITABLE` | 422 | Wisp cannot write the disk image |
| `DISK_FORMAT_UNSUPPORTED` | 422 | The disk image format is not supported |
| `DISK_IMAGE_UNSAFE` | 422 | The disk image has a backing file or an external data file; only a self-contained image is taken |
| `USB_ATTACH_FAILED` | 422 | The USB device could not be attached |
| `USB_DETACH_FAILED` | 422 | The USB device could not be detached |
| `INVALID_VM_NAME` | 422 | A VM name that reached the VM manager breaks the [name rules](#name-validation) |
| `PATH_NOT_ALLOWED` | 422 | The path resolves outside the image library and the VM's directory, or a name or a timestamp is not one path segment of the directory it is joined into |
| `BACKUP_INVALID` | 422 | The backup archive or manifest fails validation |
| `BACKUP_DEST_UNKNOWN` | 422 | An unknown backup destination id |
| `BACKUP_DEST_NONE` | 422 | No backup destination was given or configured |
| `HASH_FAILED` | 422 | The password could not be hashed for cloud-init |
| `INVALID_URL` | 422 | The URL is not an HTTP or HTTPS URL |
| `SSRF_BLOCKED` | 422 | The URL resolves to a private, loopback or reserved address, redirects too often, or redirects from `https` to `http` |
| `DNS_FAILED` | 422 | The URL's host does not resolve |
| `DOWNLOAD_FAILED` | 422 | The download failed |
| `NO_BODY` | 422 | The download answered without a body |
| `INVALID_FILENAME` | 422 | The file name breaks the [file name rules](#filename-validation) |
| `PASSWORD_EMPTY` | 422 | The new password is empty |
| `INVALID_PASSWORD` | 422 | The current password is wrong on change-password |
| `INVALID_OIDC` | 422 | The SSO settings are incomplete or invalid |
| `INVALID_BACKUP_SCHEDULE` | 422 | The backup schedule is invalid |
| `INVALID_SETTINGS` | 422 | A settings value is invalid |
| `CERTIFICATE_TOKEN_REJECTED` | 422 | Cloudflare refused the API token of the certificate setting |
| `CERTIFICATE_ZONE_NOT_FOUND` | 422 | The token sees no Cloudflare zone that holds the certificate's domain |
| `TOKEN_INVALID` | 422 | The API token's label is whitespace only |
| `INVALID_APP_CONFIG` | 422 | The app container's configuration is invalid |
| `APP_CONFIG_ONLY` | 422 | An app container is configured through its app config, not this field or mount |
| `APP_RELOAD_FAILED` | 422 | The app refused its new configuration on reload |
| `UNKNOWN_APP_TYPE` | 422 | No app type by that name |
| `INVALID_CONTAINER_IMAGE_REF` | 422 | The image reference is malformed |
| `IMAGE_PULL_FAILED` | 422 | The image could not be pulled |
| `CONTAINER_IMAGE_ARCHIVE_INVALID` | 422 | The upload is not an image archive containerd can import; the detail carries its message. A job's error only |
| `CONTAINER_IMAGE_ARCHIVE_UNNAMED` | 422 | The uploaded archive names no image. A job's error only |
| `CONTAINER_IMAGE_PLATFORM_MISMATCH` | 422 | An image in the uploaded archive is not for the host's platform. A job's error only |
| `CONTAINER_IMAGE_LOCAL` | 422 | The image is under `localhost/`, this host's own, so it is not pulled. A check's `skipped` event only |
| `INVALID_CONTAINER_NAME` | 422 | A container name that reached the container manager breaks the [name rules](#name-validation) |
| `INVALID_CONTAINER_MAC` | 422 | The MAC address is malformed |
| `INVALID_CONTAINER_MOUNTS` | 422 | A mount's shape is invalid |
| `INVALID_CONTAINER_SERVICE` | 422 | An mDNS service's shape is invalid |
| `INVALID_CONTAINER_DEVICES` | 422 | A device passthrough entry is invalid |
| `CONTAINER_MOUNT_DUPLICATE` | 422 | Two mounts share a name or a container path |
| `CONTAINER_MOUNT_TYPE_MISMATCH` | 422 | The operation does not apply to this mount's type |
| `CONTAINER_ZIP_INVALID` | 422 | The upload is not a readable zip |
| `CONTAINER_ZIP_UNSAFE` | 422 | The zip holds entries that would land outside the mount |
| `CONTAINER_MOUNT_SOURCE_MISSING` | 422 | The mount's host source does not exist |
| `CONTAINER_MOUNT_SOURCE_WRONG_TYPE` | 422 | The mount's host source is not the expected file or directory |
| `CONTAINER_MOUNT_SOURCE_UNSAFE` | 422 | The mount's host source resolves outside its storage |
| `RUNNER_INPUT_INVALID` | 422 | A part of the input sent for a folder is not a `.tar.gz` that can be read, or has anything but zero bytes after its end; the detail names the part |
| `RUNNER_INPUT_UNSAFE` | 422 | A part of the input has a path, or holds an entry, that is absolute, leaves its folder or passes through a symbolic link the input makes, a path that is a folder at one place of the input and a file or a link at another, a file or a link where the image's working directory has to be, or a folder there or on the way that its owner cannot enter (these in the run's record, the run `failed`), an entry of a kind that is not allowed, or a path or link target over 3840 bytes or with a segment over 255; the detail names the part, and the entry, or the path on the way to the working directory |
| `RUNNER_INPUT_FOLDER_UNKNOWN` | 422 | A part of the input is named for none of the runner's folders; the detail names the part |
| `CONTAINER_MOUNT_FILE_TOO_LARGE` | 422 | The mount file exceeds the content cap |
| `CONTAINER_MOUNT_FILE_NOT_UTF8` | 422 | The mount file is not UTF-8 text |
| `MOUNT_INVALID` | 422 | The host mount's settings are invalid |
| `DISK_MOUNT_INVALID` | 422 | The removable disk mount's settings are invalid |
| `SMB_INVALID` | 422 | The SMB share's settings are invalid |
| `INVALID_NETWORK_BRIDGE_NAME` | 422 | The bridge name is invalid |
| `INVALID_NETWORK_BRIDGE_PARENT` | 422 | The bridge's parent interface is invalid |
| `INVALID_VLAN_ID` | 422 | The VLAN id is out of range |
| `SECTION_INVALID` | 422 | The sidebar section or assignment is invalid |
| `HOME_INVALID` | 422 | The home-page group or tile is invalid |
| `SSH_KEY_INVALID` | 422 | The text is not one SSH public key |
| `RATE_LIMITED` | 429 | Too many attempts from this address; the detail says when to retry |
| `INTERNAL_ERROR` | 500 | An error without a code: a fault on the server |
| `CONFIG_INVALID` | 500 | `wisp-config.json` fails its strict read |
| `LIBVIRT_ERROR` | 500 | libvirt refused or failed the call |
| `VM_STOP_TIMEOUT` | 500 | The VM was not off 5 min after its stop asked the guest to shut down; it is left as it is. A job's error only |
| `VM_DELETE_INCOMPLETE` | 500 | The VM was deleted, but its folder could not be removed; the detail names it |
| `CONTAINERD_ERROR` | 500 | containerd failed the call, or did not answer in time |
| `CONTAINER_DELETE_INCOMPLETE` | 500 | The container was deleted, but its network lease was not released; the detail names the cause |
| `LOG_READ_FAILED` | 500 | The log of a container's or a runner's run could not be read from disk |
| `DISK_INFO_FAILED` | 500 | The disk image could not be inspected |
| `NVRAM_COPY_FAILED` | 500 | The VM's UEFI NVRAM could not be copied |
| `BACKUP_FAILED` | 500 | The backup failed |
| `BACKUP_RESTORE_FAILED` | 500 | The restore failed |
| `CONTAINER_ZIP_EXTRACT_TIMEOUT` | 500 | The zip extract was stopped at its bound |
| `CONTAINER_MOUNT_WRITE_STALLED` | 500 | Writing an upload into a file mount made no progress and was stopped at its bound; the file holds part of it |
| `LIBRARY_IO_FAILED` | 500 | A read or write in the image library failed |
| `GITHUB_API` | 500 | GitHub's release API answered wrongly |
| `NO_ASSET` | 500 | The release has no tarball asset |
| `GITHUB_KEYS_UNAVAILABLE` | 502 | GitHub could not be asked for the user's keys, or answered neither 2xx nor 404 |
| `CERTIFICATE_DNS_UNAVAILABLE` | 502 | Cloudflare could not be asked about the certificate's domain |
| `CERTIFICATE_ISSUE_FAILED` | 502 | The certificate job failed; the detail names the step and carries the certificate authority's or Cloudflare's message. A job's error only |
| `NO_CONNECTION` | 503 | libvirt is not connected |
| `NO_CONTAINERD` | 503 | containerd is not reachable |
| `BACKUP_DEST_NOT_FOUND` | 503 | The backup destination's path does not exist |
| `BACKUP_DEST_NOT_WRITABLE` | 503 | The backup destination cannot be written |
| `BACKUP_MOUNT_FAILED` | 503 | The backup destination's mount could not be mounted |
| `UPDATE_CHECK_UNAVAILABLE` | 503 | The OS update helper is missing, failed, or went silent past its bound |
| `POWER_UNAVAILABLE` | 503 | The host power helper is missing or failed |
| `SMB_MOUNT_UNAVAILABLE` | 503 | The SMB share could not be mounted or reached |
| `DISK_MOUNT_UNAVAILABLE` | 503 | The removable disk could not be mounted or unmounted |
| `CONTAINER_MOUNT_SOURCE_NOT_MOUNTED` | 503 | The host mount behind a container mount is not mounted |
| `CONTAINER_DEVICE_MISSING` | 503 | A passthrough device is not present on the host |
| `CONTAINER_NETWORK_SETUP_FAILED` | 503 | The container's network could not be set up |
| `NETWORK_BRIDGE_UNAVAILABLE` | 503 | Managed bridges are not available on this host (no netplan, or the helper is missing) |
| `NETWORK_BRIDGE_NONE` | 503 | The host has no bridge for a new VM's NIC: setup was never finished |
| `NETWORK_BRIDGE_APPLY_FAILED` | 503 | netplan failed to apply the bridge change |
| `SHUTTING_DOWN` | 503 | Wisp is shutting down: the job was not started, or the run not started, stopped or killed; ask again once Wisp is back |

### Internal codes

Thrown, but never sent to a client: each is caught where it is thrown, or stops the start
before the port opens.

| Code | Status | Where it ends |
|------|--------|---------------|
| `ABORT_ERR` | — | An OS update step stopped by its caller |
| `AVAHI_TIMEOUT` | — | An avahi call past its bound; logged |
| `OIDC_CALLBACK_INVALID` | — | The OIDC callback, which redirects to `/login?sso=error` and logs it |
| `OIDC_DISCOVERY_FAILED` | — | The same |
| `OIDC_JWKS_FAILED` | — | The same |
| `OIDC_PROVIDER_UNREACHABLE` | — | The same |
| `OIDC_STATE_INVALID` | — | The same |
| `OIDC_TOKEN_EXCHANGE_FAILED` | — | The same |
| `OIDC_TOKEN_INVALID` | — | The same |
| `SMART_DEVICE_NOT_FOUND` | — | A disk's SMART read, which reports it as `smart.error` in the hardware inventory |
| `SMART_HELPER_UNAVAILABLE` | — | The same |
| `SMART_INVALID_DISK_NAME` | — | The same |
| `SMART_INVALID_JSON` | — | The same |
| `SMART_READ_FAILED` | — | The same: the helper failed, and its error line says why (smartctl not installed, no answer, past its limit) |
| `RUNTIME_ENV_INVALID` | — | The start: `config/runtime.env` fails its strict read |
| `CONFIG_PATH_NOT_ALLOWED` | — | The start: an installed Wisp is given `WISP_CONFIG_PATH`, which is for development and tests ([CONFIGURATION.md → Optional `config/runtime.env`](CONFIGURATION.md#optional-configruntimeenv)) |
| `PASSWORD_FILE_UNREADABLE` | — | The start: `config/wisp-password` cannot be read |
| `PASSWORD_FILE_UNSUPPORTED_FORMAT` | — | The start: `config/wisp-password` is not in the `scrypt:salt:hash` shape |
| `DEFAULT_BRIDGE_INVALID` | — | The start: `WISP_DEFAULT_BRIDGE` names no host bridge |
| `MIGRATION_SETUP` | — | The start: a state migration file is malformed |
| `MIGRATION_FAILED` | — | The start: a state migration failed |
| `SYSTEMD_NOTIFY_FAILED` | — | The start: the readiness message could not be sent |
| `DNS_FORWARDER_UNAVAILABLE` | — | The start: the containers' DNS forwarder could not bind |

## Request validation

One validator checks every route's params, query and body, and every MCP tool's arguments,
against a JSON Schema. What it refuses is `VALIDATION_FAILED`, the detail naming the part
and the first field that fails (`body/vlanId must be number`).

- **An unknown key is refused, never dropped** (`body: unknown key "x"`). A route that
  declares no query or body takes none, though a command without a body accepts an empty
  object.
- **A JSON body is not coerced**: `"22"` is not a number. A query and path params arrive
  as text and are coerced to the type their schema names.
- A key left out takes its schema's default, where there is one.
- A route's own 4xx codes are for what a schema cannot say: a name of blanks only, a
  duplicate, an id that names nothing.
- `npm run check` fails a route whose schemas are missing or leave an object open. One
  that must take keys it does not list (an app's config, a map) is marked `openOnPurpose`.

### Name validation

- A VM's, a container's and a runner's name is a path segment, used as sent and never
  trimmed. The rules are the shared schemas' (`backend/src/lib/validation.js`), the same
  in a URL, a body and an MCP argument, so a bad name is `VALIDATION_FAILED`.
- A container's name is also its id in containerd, and is held to containerd's rule for
  one ([CONTAINERS.md](CONTAINERS.md#name-validation)).
- **The managers check a name again** (`INVALID_VM_NAME`, `INVALID_CONTAINER_NAME`), for
  callers without a schema. Every path built from a name or a backup's timestamp is
  checked where it is built: one segment, staying below its directory, else
  `PATH_NOT_ALLOWED`.

### Path policy for VM disks and ISOs

A path outside the allowed places is `PATH_NOT_ALLOWED`
([VM-MANAGEMENT.md](VM-MANAGEMENT.md#allowed-paths)).

### Filename validation

A library file's name is a bare file name: no separator, no `..`, no leading dot. Else it
is `INVALID_FILENAME`.

## In the client

Every failure is one object, an `ApiError` with the status, the code and the detail
(`frontend/src/api/errors.js`). How long an error stays and how it is dismissed:
[FRONTEND-RULES.md](../FRONTEND-RULES.md), Errors.

### Client codes

The client gives the errors it makes itself codes of its own, `CLIENT_CODES` in the same
file. The server never sends them.

### Where an error shows

- A workload's action error shows in a bar under the page's header, on every tab, until it
  is dismissed or the next action on that workload begins.
- A card's error shows in the card, under its header, and a job's in its progress area.
- An error thrown while drawing the page ends in one boundary for the whole app
  ([UI.md](UI.md#render-error-screen)).

### Stream refusals

- **A 4xx with Wisp's error body ends a stream.** Asking again would get the same answer,
  so the caller gets the error and the client does not reconnect. A lost session goes to
  the login page instead.
- **Anything else reconnects with backoff**: a 5xx, a dropped connection, and a 4xx
  without that body, which is a proxy's answer and not Wisp's.
- A job's progress stream that answers 404 is `JOB_GONE` to whoever waits for the job.
- The events stream never ends silently: its refusal shows in the top bar, where the host
  stats are.

### Stream error frames

An error frame never replaces the data. The client keeps the last good payload and shows
the error beside it until a good frame comes.

### Stale responses

Every record a view shows is read through one cache (`frontend/src/store/recordCache.js`).
A view never shows an older answer after a newer one, and a failed read that a newer one
replaced shows nothing. A failed read keeps the data already shown. A page shows only what
its URL names, so a slow answer for the previous workload never reaches the present one.
The record's own not-found means it is gone, not that the read failed.
