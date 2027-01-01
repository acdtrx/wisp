# The start's container steps wait for containerd

## What it is for

Wisp does a few things for containers and runs once, at its start: it resumes a container
an interrupted backup left paused, starts the containers with `autostart`, removes what an
interrupted image import left in containerd, ends or follows again the runs recorded as
on, and sweeps what ended runs left. When containerd does not answer at that moment, Wisp
connects to it later (the retry is in `containerManagerList.js`), and none of these ever
runs: autostart containers stay stopped, a run cut mid-start stays `starting` for good,
and leftovers stay, until Wisp is restarted by hand.

The service is ordered after containerd, so this takes a containerd that failed to start
and was fixed later. It is rare, and it should mend itself.

## What changes

- These steps run once per start of Wisp, when containerd first answers: at the start
  when it answers then, as today and in today's order, before the port opens; later
  otherwise.
- They run once. A later reconnect (containerd restarted while Wisp runs) does not run
  them: a container stopped by hand must not be started by a restart of containerd.
- Wisp's start does not wait for containerd: the port opens as today.
- Run late, the port is open and commands arrive beside them. They undo nothing begun
  since Wisp started:
  - a container being started, stopped, backed up or restored by a command is passed
    over, as autostart already does for a busy one, and a container paused by a backup
    that is running now is not resumed;
  - an image import that is running keeps its names in containerd;
  - a run started since Wisp started is neither ended nor swept, whatever state its
    record is in, and keeps its task, its address and its name.
- A run that was on is followed or ended, never started again: that is today's rule and
  stays.
- Wisp stopping while the late steps run stops them cleanly, with no error from a closed
  connection beyond a log line.

The specs say this in `docs/specs/CONTAINERS-LIFECYCLE.md` (When the backend starts),
`docs/specs/RUNNERS.md` (A run) and `docs/specs/CONTAINERS-IMAGES.md`. They are written
already; tell the design session if the build shows one of them wrong, and do not edit
them.

## What to check first

The backlog entry says a run that was on "cannot be stopped and is never removed" when
containerd is down at the start. From a read of `runLifecycle.js`, `adoptRun` needs no
containerd and `followToEnd` asks again with a backoff, so a `running` run seems to be
followed once containerd answers, and only `reconcileStartingRun` and the sweep are lost.
Settle which it is with a test, and report it.

## Done when

- Tests cover: containerd answering at the start (unchanged order); containerd answering
  later (each step runs once); a second connect (nothing runs); the three "undo nothing
  begun since" cases.
- `npm run check` passes.
- `CHANGELOG.md` has a Bug Fixes line under the top dated section, and the two backlog
  entries ("A run is not followed again when containerd is down at Wisp's start",
  "Container autostart does not run when containerd connects after Wisp started") are
  removed from `docs/BACKLOG.md`.
- The check on a real host is the design session's, after the build: do not deploy
  anywhere and do not ssh to any host.
