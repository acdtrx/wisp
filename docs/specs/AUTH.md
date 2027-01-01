# Authentication

Who may call what, and how they prove it. Wisp has one user and one password, no accounts
and no roles. A browser carries a session cookie, and a program an API token. The bodies
and answers of `/api/auth/*` are in the schemas of `backend/src/routes/auth.js`.

## Sessions

- A login sets two cookies: `wisp_session`, the session's token, which scripts cannot
  read, and `wisp_csrf`, which the client reads. The session travels in its cookie only,
  never in a header or a URL.
- **Wisp keeps the sessions it has**, in `config/sessions.json`: each sign-in, by password
  or by single sign-on, starts one, and its token is a random value that says nothing by
  itself. Wisp stores the token's hash, so the file signs nobody in. A cookie whose token
  names no session there is refused (`AUTH_INVALID`). The sessions outlast a restart of
  Wisp.
- **A session lasts 7 days from its last use**, counted to the hour: a request sets both
  cookies again once the last hour's use is not yet recorded. The token and the CSRF value
  stay the same, so other tabs' requests in flight still match. A session past its 7 days
  is refused, and leaves the file at the next write.
- **A sign-out removes the session.** From then on its cookie is refused wherever a copy
  of it is, and the session's open streams and WebSockets are closed. The sessions of
  other browsers go on.
- **A sessions file that is not what Wisp writes holds no session**: Wisp starts, logs it,
  and everyone signs in again. A sign-in that Wisp cannot write to the file still works,
  until Wisp restarts.
- The cookies are `Secure` only when the request came over HTTPS: a browser drops a
  `Secure` cookie received over plain HTTP, so on a LAN install it would never sign in.
  Behind a proxy the scheme is known only through `trustedProxies`
  ([CONFIGURATION.md](CONFIGURATION.md#reverse-proxy--https-trustedproxies)).
- **A state-changing request with a session needs `X-CSRF-Token`** equal to the
  `wisp_csrf` cookie, else `CSRF_FAILED`. A GET, a stream and a WebSocket upgrade need
  none.
- The consoles also check the upgrade's `Origin`, since CORS does not cover WebSockets
  ([CONSOLE.md](CONSOLE.md)).

### Losing the session

- **To the web client `AUTH_REQUIRED` and `AUTH_INVALID`, both 401, mean the session
  is missing or expired**, and it logs every tab out on them. A route that refuses the
  request while the session is fine answers another status: a wrong current password
  is 422. A wrong password at login is a 401 of its own code, `LOGIN_FAILED`, and the
  login page does not go through the shared client.
- On a lost session, met by a REST call, an upload or a stream, the client leaves the
  reason for the login page, which shows it once, signals the other tabs and goes to
  `/login`.
- **Signing out reaches every tab.** The signal carries its reason: after a deliberate
  sign-out every tab lands on `/login?sso=signedout`, so that none signs straight back in
  through the provider, and after an expired session on `/login`. A sign-out that Wisp
  could not record, or did not answer, says so on the login page of the tab that made it.

## The password

- `config/wisp-password` holds a scrypt hash
  ([CONFIGURATION.md](CONFIGURATION.md#password-storage)). Wisp reads it when it starts,
  and no request reads it. A file that is broken or unreadable stops the start. With no
  file at all Wisp starts and nobody can sign in: a login is refused as a wrong password
  (`LOGIN_FAILED`).
- **`wispctl password` writes the file, and the new password holds from Wisp's next
  start.** The command says so and restarts nothing: the restart is the operator's
  (`wispctl svc restart`). It is run as the user Wisp runs as and refuses another, since
  under `sudo` the file would be one Wisp cannot read.
- The password is kept as it was typed, in the page and in `wispctl password`: a space at
  either end is part of it.
- **Changing the password ends every session**: a session belongs to the password it was
  started under. From the page that is at once: the change also closes every open stream
  and WebSocket, and the browser that made it gets a new session, so all its tabs stay
  signed in and only the others are out. After `wispctl password` it is at the restart,
  where Wisp drops the sessions of another password. API tokens stay valid.
- **Failed attempts are limited to 5 per address in 60 s**, then `RATE_LIMITED`. Logins,
  wrong current passwords and unknown bearer tokens share the one count, so alternating
  between them buys no more guesses. The address is the peer's own; forwarded headers
  count only from loopback and `trustedProxies`.

## Route access levels

Every route declares its level in its own options, `config: { auth: '<level>' }`, and one
hook enforces that declaration. The URL and the method play no part. `npm run
route-access` prints every route with its level.

| Level | Who may call |
|-------|--------------|
| `public` | Anyone |
| `session` | A browser session. A token gets `SESSION_REQUIRED`, before it is even checked |
| `read` | A session, or a token of any scope |
| `agent` | A session, or an `agent` or `admin` token |
| `admin` | A session, or an `admin` token |
| `mcp` | A token of any scope. Cookies are ignored, and each tool checks the scope it needs ([MCP.md](MCP.md)) |

- A token below the level gets `SCOPE_INSUFFICIENT`.
- **A `read` route's answer never carries a secret.** A GET that could (a mount file's
  content) is `agent`, and one that acts, such as an outbound request, is `admin`.
- A route without a valid level is enforced as `admin` in production, with a warning. In
  development the backend refuses to start.
- A path that matches no route runs no handler, so it is a 404, or the app's page, with no
  auth check.

## API tokens

Bearer tokens for coding agents, scripts, the CLI and MCP clients, managed in **Host → App
Config → API tokens** and sent as `Authorization: Bearer wisp_…`.

- The plaintext is in the answer that creates the token and nowhere else; Wisp stores its
  hash. The scope written in the token's text is for people, and the stored record
  decides.
- A token has no CSRF check, since a browser never sends it by itself. A request with a
  bearer header never falls back to its cookies.
- A token does not expire and keeps its scope for life. Revoking it takes effect on the
  next request.

### Scopes

`read`, `agent` and `admin`, each holding the one before it: the routes of its level and
below, and the `mcp` route.

### The `agent` scope

For a coding agent that builds, runs and updates containers and runners, and starts and
stops VMs. It cannot delete, give a workload more reach into the host, create or edit a
VM, or change the host. The token form preselects it.

It may, beyond `read`:

- Create a generic container on the default bridge; start, stop, restart and kill it; and
  change its image, command, env, limits, restart policy, start at boot, scheduled backup,
  Local DNS, icon and announced services.
- Change an app's config, in the fields the app marks as agent-writable
  ([CUSTOM-APPS.md](CUSTOM-APPS.md#backend-app-module-interface)).
- Add and edit mounts kept on this host, upload a file or a zip into one (a zip replaces
  the folder's content), and read and write a file's content.
- Upload an image, check for image updates, and back a container up.
- Create a runner on the default bridge, change its settings, update its image, start,
  stop and kill its runs, and fetch their output.
- Start, stop, restart and force stop a VM.

It stays `admin` to:

- Delete anything but a service: a container, a mount or its data (emptying it with
  `init` too), an image, a backup, a runner.
- Restore a backup, eject an app, rename a container, create one from an app, or change an
  app's other fields.
- Give a workload reach into the host: a mount on a storage share or drive, devices,
  running as root, the bridge and the MAC.
- Do anything else with a VM, its backups included, or with the host: storage, bridges,
  power, updates, settings, the certificate, the library, sections, the home page.

**Narrowed requests.** An `agent` route may take less from an `agent` token.

- The refusal is `SCOPE_INSUFFICIENT`, naming the key or the reason. It comes after the
  schema check and before anything is written or started.
- Refused body keys are declared in the route's options (`agentRefuses`), and `npm run
  route-access` prints them. A refusal that depends on what is stored (a mount's backing,
  an app's fields) is made by the operation, which is told the caller's scope.

**The scope is no wall around the containers that exist.** An `agent` token may change the
image, command and env of any container, so its new image gets whatever that container was
given: root, a device, a storage share. It also reads any mount file that is not marked
secret.

### Denied surfaces

`session` routes are out of every token's reach:

- **The consoles**, so a leaked token never opens a shell or a VM's screen.
- **Logout, the password and the tokens**, so a token cannot make or revoke another.
- **The SSO settings**, because whoever sets the issuer decides who can log in. `PATCH
  /api/settings` refuses an `oidc` key from every caller (`OIDC_SESSION_ONLY`), which
  leaves the session route as the only way to write them.

## OIDC / SSO login

Optional sign-in through an OpenID Connect provider. It gives the same session as the
password, which stays configured and keeps working as the backup. It is set up in **Host →
App Config → Single sign-on**.

- **The provider decides who gets in.** Wisp takes anyone the provider signs in for its
  client as its one user, so restrict the client there.
- **Register `<origin>/api/auth/oidc/callback` with the provider.** The origin is that of
  `advertisedUrl` ([SETTINGS.md](SETTINGS.md)) when it is set, else the request's. Set it
  when Wisp is behind a proxy or has more than one name.
- **The issuer is trusted fully.** Its discovery document names where the client secret
  goes and whose keys sign the login. The document must name the configured issuer, and
  under an `https` issuer every endpoint it names must be `https`. A plain `http` issuer
  is allowed, for a provider on the LAN, and then anyone on the network path can log in.
- The issuer may be on a private address: its requests go through the fetch for
  operator-set endpoints, not the SSRF-guarded one, which is safe because only a session
  sets the issuer. No redirect is followed.
- **The stored client secret belongs to its issuer and client id.** Changing either
  without a new secret is refused (`INVALID_OIDC`), and clearing either drops the secret,
  so it is never sent to another provider.
- **Register Wisp as a confidential client.** The flow is the authorization code with PKCE
  and the client secret. The secret is sent as `client_secret_basic`, or as
  `client_secret_post` when the provider advertises that and not the other.
- The ID token's signature, issuer, audience, dates and nonce are checked; it must be
  signed with RS256, RS384, RS512, ES256 or ES384.
- A login has 10 minutes to come back, and its `state` works once. When too many are
  pending the oldest is dropped, never the new one refused: the route is public, so a
  flood must not lock SSO out.
- Both SSO routes answer GET only, with no automatic `HEAD`, so a link checker or a
  prefetch neither starts a login nor uses one up.

**No dead ends.** Every failure returns to the login page with a marker: `?sso=cancelled`,
`?sso=disabled` or `?sso=error`. A sign-out leaves `?sso=signedout`. The login page goes
to the provider by itself only when SSO is on and no marker is there, which is what breaks
the loop.
