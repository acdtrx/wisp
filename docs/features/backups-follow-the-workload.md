# Backups follow the workload, not its name

## What it is for

A backup is stored under the workload's name (`<destination>/vms/<name>/<timestamp>/`,
`<destination>/containers/<name>/<timestamp>/`), and everything that asks "whose backup is
this" answers by that folder name. A rename does not touch the folders, so afterwards:

- the Backups view shows the renamed workload with no backups, and its backups under a
  workload that "no longer exists";
- a container's earlier backups cannot be restored in place, since the backup must name
  the container;
- scheduled retention never prunes the backups left under the old name;
- a workload made later under the old name takes them as its own: they show on its card,
  retention prunes them as its, and a restore in place puts another container's data over
  it.

## What changes

A backup belongs to a workload by the workload's id: a VM's libvirt UUID, a container's
`uuid`. Both survive a rename, and a restore as new gives a new one.

- The manifest of a backup records the id of the workload it was taken from.
- Whose backup it is: the live workload of that kind with that id. A backup whose
  manifest has no id (every backup made before this, and one of a container that has no
  `uuid`) belongs to the live workload that has its folder's name, as today.
- Folders stay as they are. A backup is stored under the name the workload has then, and
  a client still names a backup by destination id, folder name and timestamp. No backup
  on disk is moved or rewritten, and there is no migration: a destination may be away.
- The backup lists say, for each backup, which live workload it belongs to, by its name
  now, or that none does.
- The Backups view groups by that: a renamed workload's card holds the backups taken
  under its earlier names beside the new ones. Backups that belong to no live workload
  keep a card of their own by folder name, shown as a deleted workload's, also when a
  live workload of that kind has the same name: then there are two cards with one name,
  the deleted one marked as today.
- Scheduled retention works over the backups that belong to the container, wherever they
  are stored at that destination.
- A restore in place goes over the container the backup belongs to. With an id, the
  archive's top-level folder and the manifest's name may be an earlier name of that
  container; with no id, both must name it, as today. A backup that belongs to no
  container here is `BACKUP_INVALID` before anything is touched. The job's subject, its
  lock and its safety backup are that container's.
- A restore as new, a delete of a backup, the backup attempt status
  (`config/backup-status.json`, which a rename already moves) and the rename itself are
  unchanged.

The specs say this already on this branch: `docs/specs/BACKUPS.md` (What a backup is,
Scheduled backups, Restoring, API) and `docs/specs/UI-HOST.md` (Tab: Backups). Do not
edit them; tell the design session where the build shows a sentence wrong or missing,
with the name of any field or parameter a spec should give.

## Left to the builder

- How a list says whose a backup is (the field, its name), and what the lists' name
  filters (`?vmName=`, `?containerName=`) mean or whether anything still needs them.
- How a restore in place finds its container: the request names the backup only today,
  by the same `name` that named the container.
- What a card shows of a backup taken under an earlier name, if anything. The UI is
  minimal: add an element only if the page is unclear without it.
- Where the matching is done, so that the route, the scheduler and the page do not each
  do it their own way.

## What a backup is trusted for

A backup is untrusted input: whoever can write to a destination can edit a manifest. An
id in a manifest decides which card a backup shows on and which container a restore in
place goes over, and a restore in place always asks the operator first and checks the
archive as today. Nothing else may follow from a manifest's id. Say in the report what a
forged id can and cannot do.

## Done when

- Tests cover: a backup taken, the workload renamed, a second backup taken: both belong
  to it and are listed so; retention prunes across both folders; a restore in place of
  the earlier one works; a new workload under the earlier name gets none of the id-bearing
  backups, and a restore in place of one of them over it is refused; a backup with no id
  behaves as today in each of these.
- The same for a VM where it applies (listing and grouping; a VM has no restore in place
  and no retention).
- `npm run check` passes.
- `CHANGELOG.md` has a line under the top dated section, and the entry "A rename leaves
  the workload's backups under its old name" is removed from `docs/BACKLOG.md`.
- The check on a real host is the design session's, after the build: do not deploy
  anywhere and do not ssh to any host.
