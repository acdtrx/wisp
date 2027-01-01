# Containers — images

How images are named, pulled, uploaded and updated. They live in containerd's store; the
image library lists them. Runners use the same ones.

## Image management

- **A reference is read as Docker reads it.** The first part is a registry when it has a
  `.`, a `:` or an uppercase letter, or is `localhost`; anything else is on Docker Hub, an
  official image under `library/`. So `caddy:2` is `docker.io/library/caddy:2`, and
  `nas:5000/app` stays as written. No tag is added.
- **A name containerd holds exactly as given is used as it is**, neither normalized nor
  pulled. So an image loaded by hand, or picked from the library, works by its own name.
- **Every writer stores the same form** of a reference: a create, an image change, an
  image update and the MCP tools store the exact local name when there is one, else the
  normalized reference, which is the name a pull stores the image under.
- An image is taken for the host's platform (`linux/<arch>`) and only its layers are
  downloaded. An image without it fails, naming the platforms it has: there is no fallback
  to another, because a registry may list Windows first.
- A pull has no percentage, because containerd gives none.
- **A delete takes the name as the library lists it**, never a normalized form: `myapp:v1`
  does not delete `docker.io/library/myapp:v1`. It is refused while a container's image is
  that name, as written or normalized, while a runner's is, and when Wisp cannot tell.
- A start whose image is missing pulls it once.

### `localhost/` images

- **A `localhost/` image is this host's own and is never pulled.** The registry is
  `localhost` in any case, with no port; `localhost:5000/app` is a registry on this host,
  and is pulled.
- Wherever another reference would be pulled, a `localhost/` one uses what containerd
  holds, and is `CONTAINER_IMAGE_NOT_FOUND` when it holds none.
- An uploaded image and a registry's image of the same repository stand side by side, and
  no check replaces one with the other.

## Uploaded images

An image built elsewhere runs here with no registry: its archive, the tar `docker save` or
`podman save` writes, is uploaded and imported.

- **It is stored under `localhost/`**, its registry replaced: `myapp:v1` and
  `ghcr.io/me/app:2` become `localhost/myapp:v1` and `localhost/me/app:2`, and Docker
  Hub's `library/` is dropped. A name already under `localhost/` is kept.
- An archive can hold several images. **It is taken whole or refused whole**: when it
  names no image, has a name that is no valid reference, gives one `localhost/` name to
  two different images, or has an image that is not for this host.
- An import creates and changes no image outside `localhost/`.
- An upload under a name that exists replaces that image. Containers running it then read
  `updateAvailable`, as after a registry's update.
- containerd can store an import only under the archive's names or under one fixed name,
  so Wisp imports under names of its own (`localhost/wisp-import-…`), then gives each
  image its real one. The first names are never listed, and no reference can use one.
- The staged archive and those names are removed when the import ends. What a crash left
  of them goes at the next start, the names once containerd answers; an import begun
  since keeps its own.

## Image updates

Wisp pulls every image of the library again, and says which containers run an older one.

- The check runs a minute after the backend starts and every hour, and by hand for every
  image or for one. How runs join and wait for each other:
  [API.md](API.md#background-jobs).
- An image that cannot be pulled (no network, a registry that needs a sign-in) is skipped
  and the check goes on, as is a `localhost/` image. containerd going away ends the check.
- **`updateAvailable` is worked out, never stored**: a running or paused container's
  `imageDigest` is not the library's digest for its reference. A stopped one reads
  `false`, since its next start takes the library's image anyway. A reference pinned by
  digest never reads `true`.
- The check refreshes the container list before it ends, so the badge is there when the
  job is done.
- **A start applies the update**: it takes the library's image, and records its digest and
  time. It does not ask the registry. There is no going back to the image before.
- The time the library shows for an image is when its digest last changed here. containerd
  moves its own time at every pull, so Wisp keeps one per digest in
  `.oci-image-meta.json`, a cache that is rebuilt when it is missing.
- The summary of the last check is in memory: its time is that of the last check of any
  kind, its counts those of the last check of every image.
