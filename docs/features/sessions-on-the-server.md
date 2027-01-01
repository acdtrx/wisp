# Sessions are kept on the server

Today a browser session is a signed token (a JWT, signed with the password's key) that
the server keeps no record of, and a sign-out is remembered in
`config/ended-sessions.json`, a list of the sessions that were ended. The user's decision:
turn it round. Wisp keeps the sessions that exist, a session's cookie holds a plain random
token, and a sessions file that is damaged means everyone signs in again, never a Wisp
that does not start.

`docs/specs/AUTH.md`, `docs/specs/CONFIGURATION.md` and `docs/ARCHITECTURE.md` on this
branch say the product as it will be (`git diff main -- docs`).

## What changes

- **A session is a record Wisp keeps**, in `config/sessions.json`, with what it needs of
  it and no more. The cookie's token is a random value; the file holds its hash, as the
  API tokens' hashes are held, and is a secret file (mode `0600`, written atomically).
- **A cookie is good when its token names a session in the file** that has not passed its
  7 days. Nothing is signed: the JWT code goes, and so does `ended-sessions.json` with
  all that reads or writes it. It was never released, so nothing migrates or removes it.
- **7 days from the last use, to the hour.** The last use is recorded at most once an
  hour for a session, when its cookies are set again; a request in between writes
  nothing.
- **A sign-out removes the session**; a session past its 7 days is dropped. The file is
  as large as the sessions that exist.
- **A sessions file that is not what Wisp writes** (no JSON, another shape) holds no
  session: Wisp starts, logs it once as a warning, and the next sign-in writes a good
  file. The same holds if it breaks while Wisp runs, should Wisp read it then.
- **A change of the password ends every session**, from the page and from
  `wispctl password` alike, with no restart of Wisp. From the page, the browser that made
  it gets a new session and every stream and WebSocket is closed, as now. How
  `wispctl password` (a shell script that writes `config/wisp-password`) ends the
  sessions of a running Wisp is the builder's to design; it needs no restart and no call
  to Wisp's API.
- **Streams and WebSockets stay tied to their session**, and a sign-out closes that
  session's, as now.
- **An update signs every browser out once**: the cookies of the release before are no
  sessions. The changelog says so.
- What the spec says of a missing or broken password file (`AUTH.md`, The password) stays
  true where that is natural. If keeping a sentence would take code that exists for that
  sentence alone, say what the code does instead and I will write it.

## Not in this work

- A list of sessions on the page, or ending another browser's session from it.
- Any change to what a session may reach, to the CSRF check, or to the API tokens.

## Verification

Through the app's own surface, as the route tests do; `backend/src/routes/signOut.test.js`
holds most of what exists:

- A sign-in makes a session; its cookie works, also in an app built again over the same
  config directory, as after a restart.
- After a sign-out the cookie answers 401 `AUTH_INVALID` on a REST route, a stream and a
  WebSocket upgrade, that session's stream and console are closed, and a second
  session's go on. The file no longer holds the session.
- A session unused for 7 days is refused and leaves the file; one used on day 6 lives to
  day 13. A request within the hour of the last recorded use writes nothing.
- The file never holds a token: a cookie's value does not appear in it.
- A sessions file with garbage in it, with another shape, or missing: the app starts,
  nobody is signed in, and a sign-in then works and leaves a good file.
- A change of the password from the page ends the other sessions and keeps the changing
  browser's. A change by the script (run `scripts/linux/setup/password.sh` as the tests
  or a throwaway install directory allow, or what it does to the files) ends every
  session of an app that is running, with no restart.
- A single sign-on login's session behaves the same.
- A cookie in the form of the release before (a JWT) is refused with `AUTH_INVALID`.

And once against a running backend on this Mac, with `curl`: sign in twice, sign out
once, restart, and each cookie answers as it should; then damage the file by hand and
start again.
