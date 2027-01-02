# A container whose record cannot be read is listed as broken

## What is wrong today

One `container.json` that cannot be read (damaged by hand or by the disk, or not
readable) fails the container list whole (`fetchContainerListFromDisk`,
`backend/src/lib/containerManager/linux/containerManagerList.js`). Everything that reads
the list fails with it, for every container: the left panel and Home, the host's running
count, MCP's overview and `list_images`, autostart and the resume of a paused container
at Wisp's start, the nightly backup run, certificate delivery, the address check, and the
in-use checks behind the removal of a host mount, a bridge or an image. The broken
container itself cannot be started, stopped, backed up or deleted: each reads the record
first and answers `PARSE_ERROR`.

## What it becomes

The specs on this branch say it (`git show HEAD`): `docs/specs/CONTAINERS.md` (Lists and
state), `API-CONTAINERS.md` (Reading), `BACKUPS.md`, `UI-CONTAINER.md` (The page),
`UI.md` (Left Panel). In short:

- The list answers with every container. One whose record the manager's one read refuses,
  for any reason but a missing file, is a row with its name, the state `broken` and
  `error`, the reason. Every other container is as it is.
- A broken container can be deleted, and nothing else. The delete ends its process if it
  has one, and leaves nothing of it behind that a container of the same name made
  afterwards would trip on: the containerd container and task, its network namespace and
  address lease, its `.local` name, its folder (with the usual choice to keep `files/`),
  its section and its last backup attempt. What the delete cannot know without the record
  (which bridge, which lease) it finds another way or cleans up as far as it can, and
  says in the log what it left. After it, a restore as new under the same name works.
- Its detail and every other command answer the error that keeps the record from being
  read, as today.
- What Wisp does by itself for every container passes a broken one over, with one log
  line that names it, and does the others: autostart, the resume of a paused container,
  the closing of ended runs, the nightly backup, certificate delivery, the address check,
  the `.local` names, the image update check.
- What has to know what every container uses, the removal of a host mount, a bridge or an
  image, is refused while one is broken, with a message that names the container and says
  why: Wisp cannot tell what it uses.
- Readers that summarise containers (Home, the host's counts, MCP's overview, the CLI's
  list) show it as broken or leave it out of a count, whichever is true to what they say;
  none fails.
- A record repaired by hand makes it a container again at the next read, with no restart
  of Wisp.
- A folder with no `container.json` stays "not a container", as today.
- No restore goes over a broken container, and it cannot be backed up. Its backups are
  listed as nobody's (that is already so) and can be restored as new.

On the page: a row in the left panel in the stopped colour's red with "Record unreadable"
as its line and no action; on Home whatever a workload there shows, as broken; the
container's own page with its name, that Wisp cannot read its record, the reason, what
can be done (repair `container.json` on the server, or delete the container and restore
it from a backup) and Delete, with no tabs and no other action. The phone follows
`docs/PHONE-RULES.md`. The CLI and the MCP tools show the state `broken` where they show
a state.

## Not part of this

- Restore in place over a broken container.
- Listing a folder that has no `container.json`.
- VMs and runners. If a runner's record has the same weakness, report it; do not fix it.

## For the builder

- The design is yours: where "broken" is decided (one place), how a row with no record
  travels through code that expects a config, which readers take the readable ones only.
  `listReadableContainers` and `readReadableContainers` exist already and skip an
  unreadable record; look at every caller of the list and decide for each which it needs.
  Prefer few rules over a special case per caller.
- A state the rest of the code does not know must not pass as another: look at everything
  that switches on a container's state (backend, frontend, CLI, MCP, the stats stream, the
  job starters, the lock) and make `broken` an honest case of each.
- Tests: a list with one broken record among good ones; each of Wisp's own passes going on
  past it; the delete of a broken container, with and without a task, leaving the name
  free; a refused in-use check naming it; the page's row and page state.
- Remove the `docs/BACKLOG.md` entry "A container whose `container.json` is gone cannot be
  repaired from the page" only if your work closes it; it is about the missing file,
  which stays as it is, so most likely it stays.
- One `CHANGELOG.md` line under Bug Fixes in the top dated section.
- Do not edit `docs/specs/*` nor the rule docs; report each sentence the build shows wrong
  or missing, with the words and file:line. Say what error code a broken container's
  detail answers for a damaged file and for one that cannot be opened.
- `npm run check` passes. Do not ssh, deploy or download. Say what a check on a Linux host
  should do.
