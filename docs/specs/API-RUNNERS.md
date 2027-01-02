# API — Runners

The routes of runners and their runs. What a runner and a run are, and what a start's
input may hold: [RUNNERS.md](RUNNERS.md). The routes, their access levels, bodies and
answers are the schemas' (`routes/runners.js`); access levels, errors, command responses,
jobs and the events stream are [API.md](API.md)'s. This file holds what those do not show.

## Shared by every route here

- **Jobs on a runner.** Creating a runner, updating its image and deleting it are jobs
  whose subject is the runner. While one runs, every other command on that runner, a start
  included, is refused with `RUNNER_BUSY`, naming the job. The result of a create and of a
  delete is `{ name }`, and of an image update `{ name, image, imageDigest }`.
- **Starts never wait for each other**, and an input that is uploading does not hold the
  runner: a job can take it meanwhile, and the start is then refused once its input is in.
  A runner deleted meanwhile refuses the start with `RUNNER_NOT_FOUND`, also when another
  was made under its name: the input was sent to the one that is gone.
- **An `agent` token** never chooses a runner's bridge: one it creates is on the default
  bridge, and it edits any runner but for its `network`. It deletes none
  ([AUTH.md](AUTH.md)).
- **While containerd is down**, a create, an image update, a delete, a start, a stop and a
  kill answer `NO_CONTAINERD`. The records, the logs and the output are still read, and a
  runner is still edited; `imageDigest` is then `null`, and the `stats` of a running run
  sends an error frame at each sample.

## Runners

- **Create** pulls the image when the library does not hold it.
- **A runner's detail** carries `imageDigest`, the digest the library holds for its image
  now, which a run's record can differ from, and every run Wisp holds, newest first.
- **A broken runner's row in the list** has its name, the state `broken` and `error`, the
  reason its record cannot be read; a runner that can be read has no `state`. Its detail,
  a `PATCH`, an `image-update` and a start are that error, `PARSE_ERROR` for a damaged
  record and `INTERNAL_ERROR` for one that cannot be opened. `DELETE` works, and so does
  every route of its runs ([RUNNERS.md](RUNNERS.md#the-runner)).
- **`PATCH`** replaces `folders` whole; `envPatch` works as a container's. The image is
  not among its keys: it changes through `image-update`, which pulls it.
- **`image-update`** pulls the current image again, or moves the runner to the one given.
  A `localhost/` image is never pulled, only checked to be there.

## Runs

- **A start** is JSON, or multipart when it has an input: the text parts `label` and `env`
  (a JSON object, as text) first, then the file parts in the order they are to be
  unpacked. A file part's field name says where it goes; its file name is not read. Each
  file part can be up to 50 GiB, the limit of every upload (`backend/src/app.js`).
- **The start answers once every part is checked and the run is named, before anything is
  unpacked.** What follows is in the run's record: a start that fails from there is a run
  that ended `failed`, never an error of the request.
- **A part is checked as it arrives**, so the answer follows the upload's last byte by no
  more than a short request takes, whatever the input's size. A refusal is answered once
  the whole upload is in.
- **A stop and a kill** answer once the signal is sent; the end is in the record. A second
  stop changes nothing. A kill ends a stop's wait, and the outcome is `killed`.
- **`logs`** streams as a container's does: a `history` event with the last lines, then a
  `line` for each new one, every line once and in order. After the run's last line comes
  `{ type: "end", outcome, exitCode }`, and the response ends. A client that waits for a
  run to end follows this stream. `log` downloads the whole log.
- **`stats`** ends when the run does, after one event with the state `ended`. The sampled
  figures are `null` while the run is not `running`, and the CPU's on the first sample.
- **`output`** routes are `agent`, because a folder can hold what a `read` token must not
  see. An archive is made as it is sent, so it has no length up front. A folder's archive
  has no `HEAD`, which would count as a fetch.
