# Image library

The ISOs and disk images VMs are made from. The routes, their fields and access levels are
in `routes/library.js`, and the contracts every route shares in [API.md](API.md). The
library's screen also lists container images, which containerd keeps:
[CONTAINERS-IMAGES.md](CONTAINERS-IMAGES.md); the screen itself is in
[UI-HOST.md](UI-HOST.md).

## Files

- The library is one flat directory, `imagePath` in the config. A file put there by hand
  is in the library.
- A file's type comes from its extension alone (`fileTypes.js`): `iso`, `disk` or
  `unknown`.
- Left out of the listing: hidden files, what is not a regular file, and a link that leads
  out of the library, which a VM would be refused.
- A `.vmdk` is listed as a disk, though a VM takes only qcow2 and raw images
  ([VM-MANAGEMENT.md](VM-MANAGEMENT.md#untrusted-images)).
- Every change to the library is announced on the `changes` topic as `library`, whoever
  makes it through Wisp.

## Upload, rename, delete

- An upload is streamed to disk, up to 50 GB. It never replaces a file, and one that fails
  leaves nothing behind.
- A file that a VM's saved definition uses is neither renamed nor deleted
  (`LIBRARY_FILE_IN_USE`, naming the VMs). When Wisp cannot tell, it refuses with the
  reason the VMs could not be read.

## Downloads

- A download is a job, from a URL or from a source Wisp knows: Ubuntu Server's latest LTS
  cloud image, Arch Linux's latest cloud image, and the latest stable Home Assistant OS.
  Its result is the new file's row.
- Its progress is `{ step: "progress", percent, loaded, total }`. `loaded` and `total` are
  `null` for the known sources, and without a `Content-Length` only the end is reported.
  Home Assistant OS then sends one `{ step: "decompressing" }`, which has no percentage.
- **A name that is taken gets a ` (n)`**, so two downloads of one image both land.
- A download that fails leaves no file. A damaged archive never lands as a shorter image.
- `GET /api/library/check-url` asks the URL with a `HEAD`. A URL that cannot be downloaded
  is the check's result, a 200 with `ok: false` and the [error body](ERROR-HANDLING.md)'s
  keys, plus the `status` the URL answered with.

### SSRF protection

`ssrfSafeFetch` (`lib/outbound`) is the way out for a URL a user gives and for every
public source, inside the library and outside it. The one exception is the operator's OIDC
issuer, which may be on the LAN ([AUTH.md](AUTH.md)).

- The host is resolved once, and refused if any of its addresses is private, loopback, or
  otherwise not public (`SSRF_BLOCKED`). An IPv6 address that carries an IPv4 one is
  judged by that.
- The connection goes to the addresses that were checked: a second lookup could answer
  with others.
- Each redirect is checked the same way, up to five. One from `https` to `http` is
  refused.
- A request with a credential or a body follows no redirect, so neither reaches another
  address.

## Picker

- The library is also a picker. A VM's CD offers ISOs first, and a VM's fields never offer
  container images; a container's Image field offers nothing else.
- Picking a file gives its name, and a container image its exact reference and digest.

## Timeouts

A transfer has no total limit, only one on silence: a large image on a slow link finishes.
That is 120 s for a download, and 60 s for an upload, on both the browser's side and the
server's. Unpacking an image stops after 10 minutes without output.
