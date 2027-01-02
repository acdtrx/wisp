# Runners

A runner is a container image run on demand, to its end, any number of times. The runner
is the definition; each start makes a **run**, which gets a fresh root filesystem, its own
address on the LAN and its own folders, and leaves a record, a log and the folders the
runner keeps. The fields of a runner and of a run, their types and their limits are the
schemas' (`routes/runners.js`) and the record's (`lib/runners/runnerRecord.js`); how the
routes behave is in [API-RUNNERS.md](API-RUNNERS.md).

## Principles

- **A runner never runs itself.** It has no autostart, no restart policy and no schedule:
  only a start makes a run, and nothing starts a run again.
- **Every run is clean.** A run shares nothing with another run and carries nothing over
  from the one before.
- **Runs are independent.** Several runs of one runner can be on at once, and Wisp sets no
  cap on how many: the limits are per run.
- **Wisp keeps recent history, not an archive.** Whoever needs a run's output longer
  fetches it. A runner and its runs are in no backup.
- **A run is a container's process**: what it runs with is what a container runs with
  ([CONTAINERS.md](CONTAINERS.md), [CONTAINERS-NETWORK.md](CONTAINERS-NETWORK.md)), except
  where this file says otherwise.
- **A run has one user.** Its process runs as the Wisp deploy user, never as root, and
  cannot become another user: a setuid program or `sudo` in the image has no effect.

## The runner

- `/var/lib/wisp/runners/<name>/runner.json` is the source of truth for a runner, and
  `runs/<run>/` beside it holds each run's record, log and folders. The directory and the
  file are owner-only, because the file holds secret env values.
- A runner is not renamed. Its name follows a container's rules and is short enough for
  `<runner>-<run>` to fit a DNS label.
- Its folders are the only host folders a run sees: a runner has no mounts, no devices and
  no mDNS services.
- **An edit reaches later runs only.** A run uses the runner as it was at its start, and
  its record says what that was.
- Deleting a runner kills its runs that are on, waits for their end, then removes every
  record, log and kept folder. It is the only way to remove a runner's history at once.
  A process still on two minutes after its kill fails the delete, which leaves that run
  as it is and can be run again.
- **One runner whose `runner.json` cannot be read does not take the others with it**: it
  is listed as `broken`, with the reason, and every other runner is as it is. The reason
  says that the record is not valid JSON, with the line and column when they are known,
  or what the system said, and never quotes the file.
- **A broken runner can be deleted, and nothing else.** Its detail, an edit, an image
  update and a start answer the error that keeps its record from being read. Its runs
  that are on go to their end and can be stopped, and each run's record, log and output
  can still be read. What Wisp does by itself for every runner passes it over with a log
  line. A record repaired by hand makes it a runner again at the next read. A runner
  whose runs cannot be listed is broken the same way. A folder with no `runner.json` is
  not a runner, and a delete removes `runner.json` last, so one that failed is still
  listed and can be run again.
- What has to know what every runner uses, the removal of a bridge or an image, is
  refused while one is broken, and names it.
- **A run whose record cannot be read is in no list**, so its runner and the other runs
  are as they are. Its own routes answer the error of the read, and it leaves with its
  runner, whose delete ends it when it is on. Wisp stops following such a run: a record
  repaired by hand reads as it was written, and the run is taken up again at Wisp's next
  start.

## Folders

A folder is how files get into a run and out of it. The runner lists them, and every run
gets its own copy of each: empty, or filled by what the start sent.

- The process may write to every folder. One marked `keep` stays with the run's record and
  is its output; the others are deleted when the run ends. A build that reads a spec and
  leaves a bundle has `spec` not kept and `output` kept; a project worked on in place has
  one folder, kept.
- A folder hides what the image has at its path. No folder is inside another's path.
- **A folder's archive is a `.tar.gz` of the folder's content**, in and out: its entries
  are what is in the folder (`src/main.c`), never the folder's own name. An archive is not
  tied to a runner, so a run's output can be another's input.
- An archive keeps file modes, times, symbolic links and empty folders. What a start
  unpacks belongs to the run's user, whatever owner the archive names, and loses its
  setuid and setgid bits. A file sent by itself gets the mode `0644`.
- **An entry whose name starts with `._` is left out of what a start unpacks**, at any
  depth, because macOS's `tar` adds one beside each file with extended attributes. A file
  really named so does not travel in an archive.
- **The image's working directory may be a folder, or inside one.** Inside one, Wisp makes
  it in the run's copy when the start did not send it, so the process can write where it
  starts. A file or a link the start sent at that path, or a folder its owner cannot
  enter, ends the run `failed` with `RUNNER_INPUT_UNSAFE`.

## A run

**Its name** is two words Wisp picks (`brave-otter`), free among the runs the runner still
holds: a name can come back once its run is gone.

**What a start takes**, all optional:

- **A label**: a line of text shown with the run. The process does not see it.
- **Env**: added to the runner's, the start's value winning. It is stored in the run's
  record and shown with it, so a secret belongs in the runner's env.
- **Input**: parts, each named for where it goes. `<folder>` is that folder's archive;
  `<folder>/<path>` is one file, sent as it is, the folders on the way made.
  - Parts are unpacked in the order sent, and a file or a link at the same path replaces
    the one before: a file sent after its folder's archive replaces the archive's.
  - **Every part is received and checked before anything is unpacked.** A start is refused
    for a part named for none of the runner's folders, an archive that cannot be read or
    has anything but zero bytes after its end, a path that is absolute, leaves its folder
    or passes through a link the input makes, a path that is a folder in one place and a
    file or a link in another, and an entry that is not a file, a folder or a symbolic
    link. The answer names the part, and the entry.
  - Nothing is written outside the run's folders, and a symbolic link is stored as a link,
    never followed.

**What refuses a start makes no run**, and takes no name. A failure after the run is named
is a run that ended `failed`. A start pulls nothing: an image the library no longer holds
is such a failure.

**What the process sees**: a root filesystem from the image the library holds at that
moment, and each folder at its path. Its hostname is the run's name. Its output goes to
the run's log, readable while the run is on; the log is kept whole, neither capped nor
rotated, and the process cannot change what it has written.

**On the network.** A run has a DHCP lease on the runner's bridge and the name
`<runner>-<run>.local`, published best-effort. The record's address, there from the moment
the state is `running`, is the one to use.

- **The MAC comes from a pool of the host's**, shared by every runner and the same after a
  restart or an update of Wisp, so the LAN's router sees a few addresses that stay. A run
  takes the first address no run that is on holds, and asks for its lease under it, so the
  address tends to get the same IP again.
- **An address is a run's only while the run is on.** Its lease is given back to the
  router at the run's end. The next run most likely has the
  same IP: a caller that holds a run's address checks the record before it trusts who
  answers. The record of an ended run keeps `ip` and `ip6`, as what it had, so the check
  is on the `state`, not on whether there is an address.

**Its states**: `starting` (folders filled, image prepared, network set up), `running`,
`ended`. A run that is on with `stopRequestedAt` set is stopping. An ended run has an
outcome:

| Outcome | Meaning |
|---------|---------|
| `exited` | The process ended by itself; the record has its exit code |
| `stopped` | Stopped through Wisp: SIGTERM, then SIGKILL after the grace the runner had at the run's start |
| `killed` | Killed through Wisp |
| `failed` | The start failed after the run was named; the record has the error |
| `interrupted` | The host went down with the run on, or its end was not seen; the exit code and the usage are unknown |

- **Wisp sets no time limit on a run**, and none on what it writes to the host's disk.
- **A restart of Wisp leaves a run on.** When Wisp starts, a run whose process is gone is
  ended: `exited` with its code when containerd still holds it, `interrupted` otherwise. A
  start the restart cut before its process ran is `interrupted` too, or `stopped` or
  `killed` when that was asked of it. Wisp starts no run again.
- **With containerd down at Wisp's start**, a run stays listed as on, and is ended once
  containerd answers. A run started since is not touched by it.
- **At its end, whatever the outcome**, a run's root filesystem, its network, its name on
  the LAN and the folders that are not kept are removed. Its record, its log and its kept
  folders stay as the run left them, but for this: before the record says `ended`, each
  file and folder the run's user could not read gets the owner's read bit, and a folder
  its enter bit. From then on a fetch only reads, so any number go on together.

## Output

- The output is the run's kept folders, fetched once the run has ended: a folder as its
  archive, or one file by its path in the folder. There is no archive of the whole output.
- A path that names a folder or a link, or passes through a link, names no file. What is
  neither a file, a folder nor a link (a socket, a fifo) is left out.
- `fetchedAt` on a kept folder is when its archive was last sent whole. Fetching a file
  leaves it as it is.

## Retention

- **The newest `keepRuns` ended runs of a runner are kept.** Each start removes the older
  ones, with their record, log and kept folders, so a lower `keepRuns` takes effect at the
  next start. A run that is on does not count.
- **Whether an output was fetched changes nothing**: a caller that must not lose one sets
  `keepRuns` above what it starts between two collections.
- No caller deletes a run: it leaves by this rule, or with its runner.
