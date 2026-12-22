# A run's files, by folder and by file

Asked for by banco, the app that will drive benchmark runs through runners: for each run
it sends a seed it stores as a `.tar.gz`, byte for byte, and one small file made for
that run, and later reads single files out of what the run left.

## What it is for

A start takes several parts instead of one archive: an archive for a folder, and single
files at a path in a folder. A caller that holds a stored archive and a file made at run
time sends both, and never reads or writes tar. The output comes back the same way: one
kept folder as its archive, or one file by its path.

The archive of the whole input and the archive of the whole output go away: a folder's
archive holds the folder's content, in and out, and is the only archive shape.

## The specs it changes

Written by the design session with this file, and agreed with it:

- `specs/RUNNERS.md`: Folders, What a start takes, The record of a run (`input`,
  `folders[].fetchedAt`, no `outputFetchedAt`), Output, Retention.
- `specs/API-RUNNERS.md`: the start's multipart body and its refusals, the two output
  routes in place of the one, no `hasOutput` in a runner's runs.
- `specs/ERROR-HANDLING.md`: `RUNNER_OUTPUT_NOT_FOUND`, and the three `RUNNER_INPUT_*`
  codes' wording.
- `specs/CLI.md`: `runners run` (`--folder`, `--file`, no `--input`), `runners output`.
- `specs/UI-RUNNER.md`: the Run dialog's Input, a run's Folders and Started from, no
  Download output on a run's row and in its header.

The builder edits none of these. It reports each sentence its work makes untrue, with
file and line. `README.md` and `CHANGELOG.md` are the builder's.

## Stored data

`run.json` changes shape twice: `input` becomes the list of parts, and
`outputFetchedAt` goes while each folder gains `fetchedAt`. **Neither has a state
migration**, by the user's decision: runners were released in one beta only, and no run
it recorded is worth keeping. The code handles the new shape only
(`CODING-RULES.md` §16), so a run recorded by v3.1.0-beta.1 is not one the new release
reads: it is removed by hand on the hosts that have one, or leaves by the retention.

The builder reports what the new release shows for such a run (the runner's page, the
run's page, a new start) and the by-hand step that removes it, each as observed on
tini.

## Verification

- Unit tests for the rules that need no host: a part's name, the checks of an archive
  and of a file's path, the order of the parts, the output's path rules, the CLI's
  flags.
- What a run sees and leaves is checked on tini (`CODING-RULES.md` §14) with throwaway
  runners only, removed when the builder is done; the dialog and the run's page in a
  browser against tini.

## Milestones

### 1. A start fills each folder from an archive of its own

- A start with two parts, `a` and `b`, each a `.tar.gz` of a folder's content, of a
  runner with the folders `a` and `b`: the run's process sees each archive's files at
  that folder's path, with their modes, links and empty folders.
- One archive sent as `a` to one runner and as `b` to another fills each: nothing in it
  names a folder.
- A part named for none of the runner's folders answers 422
  `RUNNER_INPUT_FOLDER_UNKNOWN`; a part that is not a `.tar.gz`, 422
  `RUNNER_INPUT_INVALID`; an archive with an entry `../x`, 422 `RUNNER_INPUT_UNSAFE`.
  Each `detail` names the part, the last one the entry too, and no run is made.
- A start with 101 file parts answers 413 `PAYLOAD_TOO_LARGE`.
- The run's record lists each part in `input` with its name and its size, in the order
  sent; a start with no part has `input: []`.
- In the Run dialog each folder of the runner has a line with an archive to pick; a
  start with two picked shows the upload's progress, and the run's page then lists both
  parts with their sizes under Started from.
- `wisp runners run <name> --folder a=<a folder> --folder b=<a .tar.gz>` fills both
  folders; `--folder a=-` reads the archive from standard input; `--input` is refused as
  a flag the command does not have.

### 2. A start puts one file at a path

- A part named `spec/run.json`, sent as plain bytes: the process reads those bytes at
  `run.json` in the folder `spec`, a file of the run's user with the mode `0644`. A part
  named `spec/a/b.json` makes the folder `a`.
- Sent after an archive for `spec` that holds a `run.json`, the file's bytes are what
  the process reads; sent before it, the archive's are.
- `spec/../x` and `/spec/x` answer 422 `RUNNER_INPUT_UNSAFE`, and `other/x`, with no
  folder `other`, 422 `RUNNER_INPUT_FOLDER_UNKNOWN`, each naming the part. A file whose
  path passes through a symbolic link an earlier archive made answers 422
  `RUNNER_INPUT_UNSAFE`.
- A file sent at the very path of a symbolic link an earlier archive made replaces the
  link: the process reads the file's bytes there, and nothing was written where the
  link pointed.
- A file sent at the path of a folder an earlier archive made, an archive with a folder
  at the path of a file sent before it, and an entry under the path of a file each
  answer 422 `RUNNER_INPUT_UNSAFE` naming the part, and no run is made.
- The record's `input` lists the file by its name and size, among the archives, in the
  order sent.
- `wisp runners run <name> --folder spec=<dir> --file spec/run.json=<file>` sends both
  in that order; `--file spec/run.json=-` reads the file from standard input; two `-`
  in one command are refused before anything is sent.
- In the Run dialog, files picked for a folder are listed under it with their sizes, and
  the process sees each at the folder's top under its name.

### 3. A kept folder is fetched by itself

- `GET …/runs/:run/output/<folder>` of an ended run answers a `.tar.gz` of that
  folder's content, its entries not under the folder's name, as an attachment named
  `<runner>-<run>-<folder>.tar.gz`.
- That archive, sent as a part of another start, gives the second run the same files,
  modes, links and empty folders.
- A folder that is not kept, or not one of the run's, answers 404
  `RUNNER_OUTPUT_NOT_FOUND`; a run that is on, 409 `RUNNER_RUN_STILL_ON`.
- Once an archive was sent whole, that folder's `fetchedAt` is set in the run's record,
  and the other kept folder's is still `null`.
- A file and a folder a run left with the mode `000` in a kept folder have the modes
  `400` and `500` on the host once the run has ended, and are in the fetched archive
  with those modes and with what they hold. Fetching changes no mode on the host.
- While a large kept folder of a run is being downloaded, a file of the same run is
  fetched at once, and so is its other kept folder.
- `GET …/runs/:run/output` answers 404 `ROUTE_NOT_FOUND`, and a runner's runs carry no
  `hasOutput`.
- A run's page has a Download for each kept folder once the run has ended, and says
  when each was last fetched, with no reload; a run's row and its header have no
  Download output.
- `wisp runners output <name> <run> <folder>` saves
  `<runner>-<run>-<folder>.tar.gz`; `--to -` writes it to standard output; without a
  folder the command is refused with its usage.

### 4. One file of a kept folder is fetched by its path

- `GET …/runs/:run/output/record/run.json` of an ended run answers the file's bytes
  with its `Content-Length`, as an attachment named `run.json`; a file deeper in the
  folder is fetched by its whole path.
- A path with nothing at it, a folder, a symbolic link, and a path through a link each
  answer 404 `RUNNER_OUTPUT_NOT_FOUND`; a path with `..`, 400 `VALIDATION_FAILED`; a run
  that is on, 409 `RUNNER_RUN_STILL_ON`.
- Fetching a file leaves the folder's `fetchedAt` as it was.
- `wisp runners output <name> <run> record/run.json` saves `run.json` in the current
  folder; `--to -` writes it to standard output.
