# A run's input is checked as it arrives

## What it is for

A start with an input stages every part on disk, then reads each archive a second time,
whole, to check it (`checkInput` in `backend/src/lib/runners/runInput.js`, called from
`startRunnerRun` in `backend/src/lib/runnerOperations.js`), and only then names the run
and answers. For an input of several GB that second read outlasts the 45 s the browser
waits for an answer after an upload (`frontend/src/api/upload.js`): the Run dialog says
the server did not answer, the run starts anyway, and a retry makes a second run.

## What changes

- Each part is checked while it is received, so that when the upload's last byte is in,
  the start has nothing left to read: it names the run and answers.
- What is refused, with which code and with which words, stays: `RUNNER_INPUT_INVALID`,
  `RUNNER_INPUT_UNSAFE`, `RUNNER_INPUT_FOLDER_UNKNOWN`, the part named, and the entry.
  When several parts would be refused, the one the answer names may now be the first in
  the order sent.
- A refusal is still answered once the whole upload is in: a browser cannot read an
  answer sent while it uploads. What a refused start had staged is removed, as today.
- The rules of `docs/specs/RUNNERS.md` (A run, Input) and `docs/specs/API-RUNNERS.md`
  (Runs) hold as written: every part is received and checked before anything is
  unpacked, a start refused makes no run, starts never wait for each other, and an input
  that is uploading does not hold the runner.
- The runner can be edited while its input uploads (its folders are read before and after,
  `startRunnerRun`). The input must still be checked against the folders the run starts
  with. That rare case may cost a second read; the common one must not.
- Memory stays flat whatever the input's size, and a slow disk or a slow check slows the
  upload down and loses nothing.

`docs/specs/API-RUNNERS.md` (Runs) already says this. Do not edit the specs; tell the
design session if the build shows a sentence wrong.

## What to check and report

- Whether the `wisp` CLI and the MCP tools that start a run with an input had the same
  wait, and whether this change covers them.
- Whether anything else the start does between the last byte and its answer grows with
  the input's size. If so, say what, and fix it if it is the same kind of thing.
- Whether another upload in Wisp reads what it staged a second time before it answers
  (a container mount's archive, an image upload). Report it; do not change it here.

## Done when

- A test shows the start's answer does not wait on a second read of the input: for
  example by counting reads of the staged files between the last byte and the answer.
- The existing refusal tests pass, changed only where the order of refusals is theirs.
- `npm run check` passes.
- `CHANGELOG.md` has a Bug Fixes line under the top dated section, and the entry "A start
  with a large input can time out in the Run dialog and still start" is removed from
  `docs/BACKLOG.md`.
- A timing with a real input of a few GB on this Mac's dev backend, if the darwin stub
  lets a start get that far; say so if it does not. Do not ssh to any host and do not
  deploy.
