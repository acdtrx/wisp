# An image's versions are one row, and the ones in use say so

## What it is for

A session that builds an app pushes its image under a new tag at every version
(`localhost/banco:3d9edfb`, `localhost/banco:4464d85`, …). Each is a row of the image
library, so a few apps fill it with rows that differ by a tag, and nothing tells the one
a container runs from the ones left behind.

The library groups an image's versions under one row that opens, and marks each image a
container or a runner uses with what uses it. Finding the old versions and deleting them
is then quick, and stays by hand: nothing is removed automatically.

## The specs it changes

Written by the design session with this file, and agreed with it:

- `specs/UI-HOST.md`, Image Library: "An image's versions are one row" and "An image in
  use says by what".
- `specs/API-CONTAINERS.md`, `GET /api/containers/images`: `usedBy`, and when the list
  is announced.
- `specs/MCP.md`: `list_images` carries `usedBy`.

The builder edits none of these. It reports each sentence its work makes untrue, with
file and line. `README.md` and `CHANGELOG.md` are the builder's.

## Stored data

Nothing is stored and nothing is migrated: what uses an image is read from the
containers and the runners at each list.

## Verification

- Unit tests for the rules that need no host: the repository of a name (with a registry
  port, a tag, a digest, both, neither), the order of versions, and which containers and
  runners use an image.
- The macOS dev stack lists no images. The library is driven on tini (`CODING-RULES.md`
  §14) in a browser, with throwaway images only (one small image pushed under several
  tags), throwaway containers and one throwaway runner, all removed when the builder is
  done.

## Milestones

### 1. An image's versions are one row

- With `localhost/app` pushed under three tags, the OCI filter shows one row
  `localhost/app` that says it holds 3 versions and carries the newest one's Modified.
  Every image with a single version is the row it was.
- A click on that row opens it: three rows below it, the newest first, each with its
  tag, digest, size, Modified and Delete. Another click closes it. After a reload it is
  closed.
- Deleting a version from the opened row removes it and the row says 2 versions. With
  one version left, the image is a plain row again.
- Pushing a fourth tag while the library is open adds the version without a reload.
- Under the All filter the row sorts by its name among the files and opens the same
  way.
- In a container's Image picker the versions are grouped the same way: Select on a
  version fills the field with that version's exact name, and an image with a single
  version is selected from its own row, as before.
- At a phone's width the row opens, and each version's tag and Delete can be read and
  reached.

### 2. An image in use says by what

- `GET /api/containers/images` gives every image a `usedBy`: with a container on
  `localhost/app:2` and a runner on `localhost/app:3`, those two images name them and
  `localhost/app:1` has an empty list.
- For every image, `usedBy` is empty exactly when the delete does not answer
  `CONTAINER_IMAGE_IN_USE`.
- In the opened row, the versions `2` and `3` carry an In use mark naming the container
  and the runner; version `1` carries none. Closed, the row says 2 of its versions are
  in use. An image with a single version that a container uses carries the mark on its
  own row.
- With the library open, changing the container's image to `localhost/app:1` moves the
  mark from `2` to `1` without a reload, and deleting the runner takes the mark off
  `3`.
- MCP `list_images` carries the same `usedBy`.
