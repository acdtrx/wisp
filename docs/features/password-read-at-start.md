# The password is read when Wisp starts

Today every request that carries a session cookie reads `config/wisp-password` from disk,
to learn which password is in force: that is how `wispctl password`, a separate program,
ends the sessions of a running Wisp with no restart. The user's decision: `wispctl
password` is rare, and it restarts Wisp; no request reads a file for it.

`docs/specs/AUTH.md` (The password), `docs/specs/DEPLOYMENT.md` and `README.md` on this
branch say the product as it will be (`git diff main -- docs README.md`).

## What changes

- **Wisp reads `config/wisp-password` when it starts** and keeps what it read. No request
  reads it: not a sign-in, not a request with a session, not a stream or a console as it
  opens.
- **A change from the page** writes the file and changes what Wisp holds, in that order,
  and is otherwise as now: every other session ends, every stream and WebSocket closes,
  the changing browser gets a new session.
- **`wispctl password` writes the file and restarts Wisp** when the service is running,
  waiting until Wisp is ready as `wispctl svc restart` does, and says that it does. With
  the service stopped, it writes the file alone. When it wrote nothing (a password exists
  and `--force` was not given), it restarts nothing. The installer's own use of
  `password.sh` (`--stdin`, before there is a service) restarts nothing.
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
- `wispctl.sh password --force` restarts the service when it is running and not
  otherwise. There is no systemd on this Mac: show it as the repo tests its shell scripts
  (see `backend/scripts/test/` and how `scripts/linux/setup` scripts are tested, with
  stand-in commands), and say plainly what was not run for real.
- `npm run check` passes.
