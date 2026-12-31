# Settings

What a person sets on the Host pages, and how a save behaves. The fields, their defaults
and the file: [CONFIGURATION.md](CONFIGURATION.md). The routes:
[API-HOST.md](API-HOST.md#settings). The pages: [UI-HOST.md](UI-HOST.md). Each larger
setting is described with what it drives: storage mounts in [STORAGE.md](STORAGE.md),
backups and their schedule in [BACKUPS.md](BACKUPS.md), single sign-on and the password in
[AUTH.md](AUTH.md), the certificate in [CERTIFICATES.md](CERTIFICATES.md), the update
channel in [UPDATES.md](UPDATES.md#update-channels).

## Saving

- The pages show the saved settings as text. An Edit opens a form with the values as they
  were when it opened, and its Save sends only what changed. The last save wins.
- A save that fails leaves the form open, with the server's message.
- A plain on or off (LAN discovery, scheduled backups, single sign-on) is a switch that
  acts at once.
- Every open tab shows a save at once: the settings are read again when the `changes`
  topic names them, a change to a mount included.
- A secret is write-only. Its field starts empty, says whether one is stored, and keeps
  the stored one when left empty.
- A new storage path moves nothing: what is in the old one stays there. The containers'
  path has no field on a page: it is set through the API or the file.

## SSH keys

Wisp keeps a list of SSH public keys, for the VMs it sets up. A key has a name, and may be
a default for new VMs; several may be.

- **Add** takes one public key and an optional name; without one, the key's comment names
  it. A key is taken whole or not at all: a cut, wrapped or doubled paste is refused, and
  a private key is refused with a message of its own. A key added this way is not a
  default until it is marked.
- The same key is stored once, whatever its comment.
- **Import from GitHub** adds the public keys GitHub lists for a user, fetched by the
  server. Keys already in the list, and keys of a type Wisp does not take, are left out
  and counted.
- What a change here means for a VM that has the key:
  [CLOUD-INIT.md](CLOUD-INIT.md#what-is-stored). A new VM starts with the defaults chosen,
  and a key pasted in a VM's first boot setup joins the list.

## LAN discovery and the advertised URL

LAN discovery, on by default, announces this Wisp to others on the network and lists them
in the top bar ([DISCOVERY.md](DISCOVERY.md)). Turning it on or off takes effect at once.

The advertised URL is the address browsers reach this Wisp by, behind a reverse proxy for
example. With none set, each of its uses falls back:

| Used for | With none set |
|----------|---------------|
| The link other Wisps show for this one | `http://<host name>.local:<port>` |
| The sign-on callback registered with the provider ([AUTH.md](AUTH.md)) | the address of the request |
| The CLI's install lines ([CLI.md](CLI.md)) | the address of the request |
