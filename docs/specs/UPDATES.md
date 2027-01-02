# Wisp self-update

How a release is made, how a host takes one, what happens when it fails, and how stored
state follows the code.

## Pieces

- **The release** is cut by `scripts/release.sh`, which makes every check before its first
  change and leaves the push to the operator, and is built by the workflow on the pushed
  tag. The root `package.json` holds the version, alone.
- **It holds what a host runs and nothing else**, from the list in
  `scripts/stage-release.sh`, which the workflow and a deploy from a checkout share. It
  carries the built frontend and the CLI's binaries: hosts never build.
- **The backend** checks GitHub 30 s after its start and then hourly, downloads and
  verifies a release, unpacks it under `/var/lib/wisp/updates`, writes its path to the
  `target` file there, and starts `wisp-updater.service`.
- **The updater** is a systemd unit of its own, so it outlives the backend it replaces. It
  stops Wisp, keeps a copy of the install at `<install>.prev`, and runs the staged
  release's own install. A failure rolls back.
- **The page** follows the install job until it hands over (`restarting`), then asks `GET
  /api/host` until the version is the new one, and reloads. It gives up only when the
  updater can no longer be running, so a migration that takes as long as [a start
  may](#health-gated-start) is followed to its end.

## The install

The routes: [API-HOST.md](API-HOST.md#updates).

- An update is offered when the release is newer than what runs and carries both its
  tarball and its checksum. Without one an install is refused.
- **It waits for the other jobs that must finish**: while one runs, an install is refused
  with `UPDATE_JOBS_ACTIVE`, unless `force` says to cut it. The hourly checks may be cut
  and do not count.
- `force` never overrides an install in progress. An install's claim runs out with the
  updater's start limit, so an updater that died does not block installs for good.

## Privilege model

For an update the deploy user may do one thing as root: start `wisp-updater.service`. The
unit is root's and names the install folder, and the updater takes only a staged folder
directly under `/var/lib/wisp/updates`, resolved, so a tampered `target` file points it
nowhere else.

**The deploy user is still root-equivalent.** The updater runs, as root, the install of a
tree that user wrote. What guards it is what gets staged: a tarball from the configured
GitHub repository whose checksum matches, with no signature. The install tree,
`/var/lib/wisp/updates` and the deploy account are as sensitive as root.

## Update channels

`updateChannel` is `stable` or `beta`, set on the Wisp update card.

- `stable` takes GitHub's latest release, which is never a prerelease. `beta` takes the
  highest version among the recent releases, prereleases included: the highest, not the
  newest, so a stable release cut after a later beta does not win.
- Versions compare by semver, where a prerelease is below its release: a beta host is
  offered the stable release as soon as it is cut.
- **Wisp never goes to an older version.** Back on stable with a newer beta installed, a
  host waits for stable to pass it.
- The channel is read at each check; changing it installs nothing.
- `WISP_UPDATE_REPO` points a host at a fork ([CONFIGURATION.md](CONFIGURATION.md)).

## Tag convention

Tags are `v<version>`; the tarball's name has no `v`. A hyphen makes a prerelease
(`v2.2.0-beta.1`).

**A prerelease takes no CHANGELOG section**: the topmost dated section stays open through
a beta series, and the stable release takes it as its notes. A prerelease's notes are one
line.

## An update is an install with a way back

`scripts/linux/install-tree.sh` stops Wisp, copies the tree, runs setup and starts Wisp.
The installer, the updater and a rollback all run it, each from the tree it installs.

- **The keep rule** (`scripts/linux/setup/copy.sh`): in `config/` the host's own files are
  never deleted or overwritten, and the shipped examples are replaced. Everything else in
  the install folder is the release's: replaced, and removed when the release no longer
  has it. A file Wisp persists therefore lives in `config/` or outside the install folder.
- Each entry is copied beside its place and swapped in, so a full disk leaves the old one.
- The install folder never holds, nor sits in, `/var/lib/wisp` or `/mnt/wisp`.

### What installed hosts read from a release

A host takes a release with the backend, the updater and the page it already runs, however
old they are. No later release changes what those read:

- **The tag and the assets**: `v<version>`, with `wisp-<version>.tar.gz` and
  `wisp-<version>.tar.gz.sha256`, whose first word is the tarball's SHA-256. A release
  without both assets under such names is not offered.
- **One top folder in the tarball**, of any name: it is stripped.
- **`version` in the root `package.json`, equal to the tag's.** Otherwise the host's own
  backend refuses the download with `UPDATE_CHECK_UNAVAILABLE` ("Staged tree version
  mismatch"), and nothing is changed.
- **`backend/package.json`, and an executable `scripts/linux/install-tree.sh`.** The
  updater refuses a tree without them before it stops Wisp, so nothing is changed. Its
  reason is in its journal only, and the page waits to its limit.
- **How `install-tree.sh` is called and answers**: its path, its four arguments (source,
  install folder, user, group), the install lock (`/run/wisp.lock`), which the updater
  holds and passes open on file descriptor 8, and exit `0` for installed and ready. A
  later release may add phases and exit codes, and never lengthens the script's stop. The
  whole contract is in the script's header. A release that breaks it fails its install and
  is rolled back.
- **`wispVersion` in `GET /api/host`**, which the page waits for.

### The updater runs one release late

Setup replaces the updater while it runs, so a change to it acts from the next update on,
its rollback included.

- Put new work in the install or in setup, which are the new release's at once, and keep
  the updater thin.
- A release never depends on its own change to the updater. Check that change on the
  release after.

## Health-gated start

`wisp.service` tells systemd it is ready once it listens, after its migrations and boot
work. `systemctl start wisp` therefore waits for a working Wisp, fails as soon as the
backend exits first, and is the only gate an install and an update have. The host's boot
waits for it too (`multi-user.target`). The installer and `wispctl` wait the same way and
show the last log lines of a failure.

**A start has 15 minutes** (`TimeoutStartSec` in `wisp.service`), its migrations included.
One that runs past them is stopped and has failed, and an update then rolls back. In an
update they are part of the 30 minutes `wisp-updater.service` has for the whole run.

A failed start is tried again with a growing delay. The delay does not shrink while Wisp
runs well; a manual start resets it.

## Rollback

After an update the previous install stays at `<install>.prev`, one deep. Any failure once
the updater holds the lock rolls back by itself:

1. Wisp is stopped.
2. The kept copy goes back, when the install had begun. `config/` goes back with it, the
   migrations' ledger included.
3. The install folder's own install runs: its setup puts back the release's helpers, sudo
   rules and units and removes what the failed release added, and it starts Wisp.
4. When that did not bring Wisp up, the updater starts it once more.

- **A copy that could not be put back ends the rollback**: the folder may be half old and
  half new, so nothing from it is run. The log says how to finish by hand.
- Any other failing step logs a `rollback-warning:` and the rollback goes on.
- What stays changed: packages, a bridge setup made, and what migrations changed outside
  `config/`. The staged release stays too, until the next download, and the `target` file
  until the next update overwrites it.
- **By hand**, after a failed rollback or to go back on purpose, as root: `rsync -a
  --delete <install>.prev/ <install>/`, then `<install>/scripts/linux/install-tree.sh
  <install> <install> <deploy-user> <group>`. `journalctl -u wisp-updater` names the step
  that failed.

### Stops and bounds

- A stop reaches the updater alone (`KillMode=mixed`), which passes it to the step that
  runs and then rolls back. Setup ends itself within its own bound and is never killed by
  the updater, which may be a release older and does not know setup's numbers.
- The unit's stop budget covers the longest honest rollback. `npm run check` computes it
  from the numbers where they live. It also holds the page's wait to the updater unit's
  start and stop limits, and the updater's bound on stopping Wisp above what
  `wisp.service`'s own `TimeoutStopSec` allows.
- **A later release never lowers the updater unit's budgets**: setup installs the new unit
  while the old updater still runs under it.

## Service worker interaction

An update must not leave a browser on the old build. The service worker keeps the app's
shell ([ARCHITECTURE.md](../ARCHITECTURE.md), The client); the server's part: `sw.js` and
`index.html` are served `no-cache`, hashed assets as immutable, and a missing asset is a
404 that is not stored, never the page, which a browser would keep under the asset's name.

## State migrations

What an earlier release stored (VM definitions, container records, settings, file modes)
is brought to the current shape by `backend/migrations/`.

- **The backend runs them at every start, before it reads stored state for anything else,
  and nothing else runs them.** So every way of starting newer code meets migrated state.
- The ledger, `config/migrations.json`, records each by its id, because version ranges
  break on betas and rollbacks. Pending is every shipped migration without an `ok` entry.
- **A start that cannot migrate does not serve**: it logs the migration and the reason and
  exits. The next start tries again.
- They run as the deploy user; a start as root that would write is refused.
- To run one again, delete its entry.

### Runner

- The settings are read tolerantly for the migrations, since an older file is what they
  repair. The strict checks of everything in `config/` follow them.
- `config/runtime.env` is read before them, since it can say where the config is. Its
  retired keys (the old ports, helper paths and CNI folders: `RETIRED_ENV_KEYS` in
  `loadRuntimeEnv.js`) are tolerated until the migrations have removed them; anything else
  wrong in it stops the start at once.
- The managers are connected without watching events, so nothing reacts to what a
  migration changes.
- **A list is complete or it throws**: a migration over every VM or container fails when
  one cannot be read, and never records `ok` over a list it did not see. A daemon that is
  down fails only a migration that needs it.
- Reads never write, here and in normal work: what an older release left is repaired by a
  migration.
- What a migration is given (`ctx`), the files' form and the ledger's are in
  `stateMigrations.js` and `stateMigrationLedger.js`.

### Failure and rollback

A failed migration ends the start, so an update rolls back. `config/` and the ledger go
back together, and the migrations run again at the next update. What they changed
elsewhere stays, and the older release runs on it.

### Authoring a migration

- Safe to run again, and a no-op where the state is already current.
- All pending migrations and the boot work after them share [a start's 15
  minutes](#health-gated-start): one that takes longer fails the start, and the update
  rolls back.
- Outside `config/`, leave state the previous release accepts.
- Read the settings through `ctx.getConfig()`, never the strict reader; edit files in
  `config/` raw.
- Change workloads through the managers, and record every change with `ctx.recordChange`.
- Leave nothing behind in the process: no timer, listener, handle or changed module state.
- Flag a restart only on a running workload that needs one.
- Host changes that need root belong to setup.
- Never rename or renumber a shipped id. `0010` stays unused: development hosts have it in
  their ledgers.

### Shipped migrations

Each file says what it does. What the state it leaves asks of a reader:

- `0005`, `0006` and `0007` reach the backups on destinations mounted at the time. A
  backup drive that was away keeps its old modes until `chmod -R go-rwx <root>/containers
  <root>/vms`.
- **`0017` is the one whose state the release before does not fully accept.** After a
  rollback the Caddy apps keep serving, but their form has no domain or token, and a save
  asks for both again.

## Timeouts

A download and an unpacking are stopped when they make no progress and have no total
bound. One that fails, or that a stop of Wisp cuts, leaves no tarball: what it wrote is
removed when it fails, and at Wisp's next start. The numbers are in `wispUpdate.js`; setup's are in `scripts/linux/setup/bounds.sh`.
