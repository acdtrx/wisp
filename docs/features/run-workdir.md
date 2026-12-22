# A run can write where it starts

## What it is for

A run whose image starts in a directory inside one of the runner's folders
(`WORKDIR /workspace/app`, the folder `project` at `/workspace`) finds that directory
missing when the start did not send it. runc then makes it as root: the run cannot write
where it starts, and two levels deep Wisp cannot remove the run's folders afterwards, so
the retention keeps the run and deleting the runner fails. The same happens with one
folder mounted inside another.

Wisp makes the working directory itself, as the run's user, so runc has nothing to
make. A folder inside another's path, which nothing uses, is refused when the runner is
made or changed.

## The specs it changes

Written by the design session with this file, and agreed with it:

- `specs/RUNNERS.md`, Folders: "A folder is never inside another's path" and "The
  image's working directory may be a folder, or inside one".
- `specs/API-RUNNERS.md`: the create's `CONFIG_ERROR` names the new refusal.
- `specs/ERROR-HANDLING.md`: `RUNNER_INPUT_UNSAFE` also names a file or a link where
  the working directory has to be, held in the run's record.

The builder edits none of these. It reports each sentence its work makes untrue, with
file and line. `README.md` and `CHANGELOG.md` are the builder's, and so is removing the
backlog entry this resolves ("A run's folders cannot be removed when runc made a folder
two levels deep in one").

## Stored data

Nothing changes shape and nothing is migrated. No runner on the user's hosts has one
folder inside another: the rule is checked when a runner is made or changed, and a
start adds no check of its own for a record written before it.

## Verification

- Unit tests for the rules that need no host: which folder paths are refused, and where
  the working directory is made, or not, given the folders and what is on disk.
- What a run sees and leaves is checked on tini (`CODING-RULES.md` §14) with throwaway
  runners and images only, removed when the builder is done.

## Milestones

### 1. A folder inside another's path is refused

- Creating a runner with folders at `/workspace` and `/workspace/cache` answers 422
  `CONFIG_ERROR`, its detail naming both folders, and no runner is made. So does
  `/workspace` with `/workspace/a/b`, in either order of the two.
- Changing a runner's folders to such a list answers 422 `CONFIG_ERROR`, and the
  runner's folders stay as they were.
- `/work` with `/workspace`, and `/a/b` with `/a/c`, are accepted: one path is inside
  another only by whole segments.
- In the runner's page, adding a folder at a path inside another's shows the refusal's
  message, and the list is unchanged. `wisp runners create` and `wisp runners set` with
  such folders print it and exit with a failure.

### 2. The working directory inside a folder is the run's own

- An image with `WORKDIR /workspace/app`, the folder `project` at `/workspace`, a start
  that sends nothing: the process starts in `/workspace/app`, makes a file there, and
  exits 0. On the host that directory belongs to the Wisp deploy user.
- The same with `WORKDIR /workspace/a/b`. With `project` not kept, the folder is gone
  after the run; the retention removes the run when newer ones replace it; deleting the
  runner leaves no directory of it.
- With `project` kept, the fetched archive holds the file the process made, under
  `app/`.
- A start that sends `app/` with files in it: the process sees them in its working
  directory and writes beside them.
- A start that sends a file at `project/app`, and one that sends a symbolic link there,
  each end `failed` with `RUNNER_INPUT_UNSAFE` in the record, the detail naming the
  path. No process ran, nothing was made where the link points, and the run's folders
  that are not kept are gone.
- An image whose `WORKDIR` is a folder's own path (`WORKDIR /work/project`, a folder at
  `/work/project`) starts there and writes, as before. One whose `WORKDIR` is outside
  every folder starts as before, and nothing is made in any folder.
