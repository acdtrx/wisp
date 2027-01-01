# The password is read when Wisp starts

Today every request that carries a session cookie reads `config/wisp-password` from disk,
to learn which password is in force: that is how `wispctl password`, a separate program,
ends the sessions of a running Wisp with no restart. The user's decision: `wispctl
password` is rare, and the user restarts Wisp after it; no request reads a file for it,
and the command restarts nothing.

`docs/specs/AUTH.md` (The password), `docs/specs/DEPLOYMENT.md` and `README.md` on this
branch say the product as it will be (`git diff main -- docs README.md`).

## What changes

- **Wisp reads `config/wisp-password` when it starts** and keeps what it read. No request
  reads it: not a sign-in, not a request with a session, not a stream or a console as it
  opens.
- **A change from the page** writes the file and changes what Wisp holds, in that order,
  and is otherwise as now: every other session ends, every stream and WebSocket closes,
  the changing browser gets a new session.
- **`wispctl password` writes the file and restarts nothing.** When it wrote a password,
  it says that the password holds from Wisp's next start and names the command for it
  (`wispctl.sh svc restart`). The installer's own use of `password.sh` (`--stdin`, before
  there is a service) says nothing of a restart.
- **A session still belongs to the password it was started under**, and a start drops the
  sessions of another password: that is how `wispctl password` ends every session. The
  record of that in `sessions.json` stays.
- **A file that is broken or unreadable stops the start**, as now. With no file Wisp
  starts and a login answers `LOGIN_FAILED`. What Wisp answered while running with the
  file gone or broken (503 with `NO_PASSWORD_CONFIGURED`, `PASSWORD_FILE_UNSUPPORTED_FORMAT`
  or `PASSWORD_FILE_UNREADABLE`) has no case left: a code nothing can raise any more goes
  from the code and from the table in `docs/specs/ERROR-HANDLING.md` (that one table is
  yours to edit here, since `npm run check` holds the two in step; report what you
  removed).
- The two races fixed in the last day's work (a request or a sign-in that straddles a
  password change) must stay closed: with the password held in memory they should have no
  room left, and their tests say so in whatever form still makes sense.

## Not in this work

- Any change to the sessions, the tokens or the CSRF check beyond what the above needs.
- A way to tell a running Wisp of a new password without a restart.

## Verification

- No read of `wisp-password` happens on a request: show it (a test that counts or forbids
  reads of that path across a sign-in, a request with a session, a stream and a console
  upgrade, or an equally direct proof).
- A change from the page: the other sessions end, the changing browser's holds, and an
  app built again over the same config directory knows the new password and that session.
- The file replaced under a running app (what `password.sh --force` does) changes nothing
  until a restart; an app built again over the directory then knows the new password and
  no earlier session.
- A broken file stops the start; no file starts and refuses a login as `LOGIN_FAILED`.
- `wispctl.sh password --force` writes the file, says the password holds from the next
  start, and calls nothing of systemd; the installer's `--stdin` use says nothing of a
  restart.
- `npm run check` passes.
