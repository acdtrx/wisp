# Configuration

What an operator can set, and what Wisp does with a file it cannot read. It is all in
**`config/`** at the install root, which an update and a manual upgrade keep:

- `runtime.env`: optional settings of the process.
- `wisp-config.json`: the application's settings.
- `wisp-password`: the login secret.
- `ended-sessions.json`: the sessions signed out whose cookies have not yet expired
  ([AUTH.md](AUTH.md#sessions)). One that is not what Wisp writes stops the start.
- `certificate.json`: the host's certificate and its key
  ([CERTIFICATES.md](CERTIFICATES.md)).
- `migrations.json`: the state migrations that have run
  ([UPDATES.md](UPDATES.md#state-migrations)).
- `backup-status.json`: the last backup attempts
  ([BACKUPS.md](BACKUPS.md#backup-attempt-status)).

The files that hold secrets are mode `0600`, and every write by Wisp keeps them so. Every
write is atomic, so a reader sees the old file or the new one.

## Optional `config/runtime.env`

- `KEY=value` lines, for the port, the default bridge and the like. The keys an operator
  sets are in `config/runtime.env.example`; every key and its check is in
  `lib/loadRuntimeEnv.js`. Without the file, or with an empty value, the default holds.
- A variable already in the process's environment wins over the file. systemd reads the
  same file for the unit.
- **It is read strictly.** A line that is not `KEY=value` (an `export` prefix included), a
  key set twice, a `WISP_*` key Wisp does not know or a value that fails its check stops
  the start, naming the line or the key. Other keys are left alone. A key an earlier
  release wrote is accepted until its state migration has removed it.
- `WISP_DEFAULT_BRIDGE` has to name a bridge the host has when Wisp starts.
- `GITHUB_TOKEN` is used for the Home Assistant OS download only.
- **`WISP_CONFIG_PATH` is for development and tests.** It moves `wisp-config.json`, and
  with it the password, the ended sessions, the certificate and the migration ledger. An installed Wisp, a
  tree with a `RELEASE` file, refuses to start with it (`CONFIG_PATH_NOT_ALLOWED`): an
  update's rollback covers the install's own `config/` only.
- `NODE_ENV=development` is for the dev server
  ([DEPLOYMENT.md](DEPLOYMENT.md#development)).

## Application Config (`config/wisp-config.json`)

- The fields, defaults and limits are `lib/configSchema.js`'s. What each setting does:
  [SETTINGS.md](SETTINGS.md), and the spec of its area.
- Settings that hold secrets or have a page of their own (the home page, the certificate,
  single sign-on, API tokens) change only through their own routes, never `PATCH
  /api/settings`. A read never returns a secret.
- `homepage` holds only what the user changed. The tiles come from the live workloads at
  each read, so an empty one is a complete page, and an entry whose tile is gone is kept
  and not shown.
- A sidebar assignment to a section that is gone counts as Main.
- Removing or changing the backup mount takes it out of the backup schedule in the same
  write; a schedule left with no destination goes to `local`.
- **Keep every storage path outside the install folder**: an install or an update deletes
  what is there. A save in Wisp refuses such a path; a path written by hand is not checked
  for it, so Wisp starts and the data goes at the next install.

### Strict reading

- A missing file or key takes its default. Anything else wrong stops the start with a
  message naming the key: invalid JSON, an unknown key at any level, a wrong type, a value
  out of range. A typo shows in `systemctl status wisp` instead of turning into a default.
  `_comment` is the one free key.
- What an earlier release wrote is repaired first
  ([UPDATES.md](UPDATES.md#state-migrations)).
- Reads and saves share one schema, so a file Wisp wrote always starts.
- A file edited by hand while Wisp runs is parsed at the next read. A broken edit makes
  settings reads and saves fail with `CONFIG_INVALID` until it is fixed.

### Reverse proxy / HTTPS (`trustedProxies`)

Wisp serves plain HTTP, and a reverse proxy may end TLS in front of it. Wisp can set up
such a proxy itself, with the Caddy app and the host's certificate
([CERTIFICATES.md](CERTIFICATES.md)).

- **`X-Forwarded-Proto` decides the scheme**: the session cookie's `Secure` flag, and the
  OIDC callback URL when `advertisedUrl` is not set. A provider that rejects an `http://`
  callback behind an HTTPS proxy means the header is missing or not trusted.
- **Forwarded headers count only from trusted sources.** Loopback always is one. A proxy
  on another machine or in a container is added to `trustedProxies`: an address, a CIDR
  subnet, or `loopback`, `linklocal` or `uniquelocal`.
- Trust the proxy alone. Whoever is trusted can forge `X-Forwarded-For` and so get past
  the login rate limit.
- `trustedProxies` is set in the file only and read at the start, so restart Wisp after
  changing it.
- Caddy and Traefik send the headers by default. nginx needs `proxy_set_header
  X-Forwarded-Proto $scheme;` and `proxy_set_header Host $host;`.
- The offline page needs HTTPS or `localhost`, as browsers run service workers nowhere
  else ([ARCHITECTURE.md](../ARCHITECTURE.md#the-client)). Over plain HTTP the rest of
  Wisp works.

## Password Storage

`config/wisp-password` holds the hash of the login password, beside `wisp-config.json`.
The install, `wispctl password` and the password change in the UI write it. How it is
used, and what a missing or broken file does: [AUTH.md](AUTH.md#the-password).
