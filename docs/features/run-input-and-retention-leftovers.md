# Three leftovers: a replaced runner, an archive with a tail, retention's reads

Three findings of the last reviews, each small, none related to the others. Build them as
three commits.

## 1. A runner replaced while its input uploads

An input that is uploading does not hold its runner, so the runner can be deleted
meanwhile, and its staged input goes with it. A start whose runner is gone is refused
with `RUNNER_NOT_FOUND` (`startRunnerRun` in `backend/src/lib/runnerOperations.js`). But
when a runner is made again under the same name before the upload ends, the start finds
"its" runner, answers 201, and the run then ends `failed` with "could not be unpacked":
its staged files went with the first runner.

What changes: the start is refused with `RUNNER_NOT_FOUND`, as when the runner is simply
gone. The input was sent to the runner that no longer exists. No run is made and no name
is taken. `docs/specs/API-RUNNERS.md` (top section, "Starts never wait for each other")
says so already.

## 2. An archive with something after its end

`RunInput` (`backend/src/lib/runners/runInput.js`) checks an archive while it is received,
and the run unpacks the staged file later. A malformed archive can pass the check and
then fail to unpack, so the start answers 201 and the run ends `failed`, where the start
should have been refused. The shape a reviewer found: a gzip stream, then a zero byte,
then more data that is not zeros. Node's gunzip stops at the zero or goes on, depending
on how fast its reader is, so the check and the unpack can read the same file differently,
and even two checks of the same bytes can differ. The reviewer tried 640 times to use
this to write outside the run's folder, with a link and a file through it hidden in a
second gzip member, and could not: the unpack ignored the hidden part or failed with
"stream.push() after EOF". So this is not a hole today, but the check is a security
boundary and must not depend on timing.

What changes:

- Whether an archive is accepted depends only on its bytes, never on how they are split
  on arrival or how fast anything reads.
- What the check accepts, the unpack reads the same way, to the same entries. An input
  that passed the check does not fail to unpack for what it holds.
- What the check has not seen is never unpacked.
- Archives as ordinary tools write them are accepted as today: `tar czf`, the `wisp`
  CLI's folder archive (`cli/internal/foldertar`), `pigz`, and a tar with its end padded
  with zero blocks.
- Decide the rule for what may follow the archive's end (nothing, zero padding, another
  gzip member) by what gives the simplest rule that holds the points above, and report
  it in words a spec can use: `docs/specs/RUNNERS.md` (A run, Input) lists what refuses a
  start. A refusal is `RUNNER_INPUT_INVALID`, naming the part.
- The same for a run's output and for a container's archives is out of scope; say in the
  report whether another reader in Wisp (the image upload, a backup restore, the folder
  mount's zip) has the same gunzip behaviour under it.

## 3. Retention reads every manifest once per container

`pruneScheduledBackups` (`backend/src/lib/containerBackupScheduler.js`) lists a
destination's container backups after each container's backup, and since backups follow
their container by id, that list reads every manifest under `containers/` there: with 20
containers of 11 backups each, about 4,400 reads a night per destination where 220 would
do, inside each container's job.

What changes: a scheduled run reads a destination's manifests about once, not once per
container, and prunes exactly what it prunes today: the same backups, by the same rule
(`backend/src/lib/backupRetention.js`), each container after its own backup at that
destination. A backup the run itself has just made counts, and one it has just pruned
does not. Keep it simple: if the clean way to share the listing across a run is not
clearly simpler than today's code, say so and leave it.

## Rules and done

- Do not edit the specs; report any sentence the build shows wrong or missing, with the
  words.
- Tests: for 1, the replaced runner is refused and leaves nothing (no run, no staged
  file); for 2, the found shape and its neighbours are refused or accepted the same on
  every run and for every split of the bytes, and check and unpack agree (a fuzz in the
  test, kept short, is welcome); for 3, the count of manifest reads over a run with
  several containers, and the pruned set unchanged.
- `npm run check` passes.
- One `CHANGELOG.md` Bug Fixes line each for 1 and 2 under the top dated section; 3 needs
  none. Nothing to remove from `docs/BACKLOG.md`: these were never entered.
- Do not deploy and do not ssh to any host.
