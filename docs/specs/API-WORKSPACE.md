# API — Sections and home page

The sidebar's sections and the Home page's tiles. The routes, their bodies and answers are
the schemas' (`routes/sections.js`, `routes/homepage.js`); access levels, errors, command
responses and the events stream are [API.md](API.md)'s. This file holds what those do not
show.

Both are read the same way: a `GET`, or a topic (`sections`, `home`) that carries the same
envelope. A write answers with an ack, and the new envelope reaches every client on the
topic, the one that wrote included.

## Sections

User-defined groups for the workloads in the sidebar.

- **Main** (`id: "main"`, `builtin: true`) is always in the answer, first, and never
  stored. It is not renamed, deleted or reordered. A workload with no assignment is in
  Main, so assigning one to `null` or `"main"` drops its assignment, and deleting a
  section returns its workloads there.
- `assignments` maps `<type>:<name>` to a section's id, `<type>` being `vm`, `container`
  or `runner`. It is metadata: an assignment for a workload that does not exist is
  accepted and has no effect. A rename of a workload moves its assignment, and a delete
  removes it, so a later workload of that name starts in Main.
- **The array's order is the order**, not the `order` field: Main's is `null`.
- A reorder lists every section's id exactly once, without Main.
- Names are unique whatever their case.
- **Sections are not in the workload lists.** libvirt and containerd announce no
  assignment change, so those lists would go stale: sections have a topic of their own.

## Home page

The launcher's tiles. What a tile is (its URL, the workload behind it, its state) is
worked out at each read, by the rules in [UI-HOST.md](UI-HOST.md); only what a person
decided is stored, under `homepage` in `wisp-config.json`: groups, overrides and manual
links. These routes are the only way to write it, never `PATCH /api/settings`.

- Tiles and [`GET /api/overview`](API-HOST.md) read the workloads through one gather
  (`lib/deploymentOverview.js`), so the two cannot disagree. Keep it the only one.
- **A derived tile's id is its URL**, normalized, so ids travel in the body and not in the
  path. When the URL changes it is another tile: the overrides and the group stay with the
  old id. A manual link's id is its own, and an edit keeps it.
- A tile whose link points outside this Wisp, and every manual link, has `workload: null`.
- **Hidden tiles are sent**, so that they can be brought back; a client hides them.
- `conflicts` lists the links that lost to this tile for the same URL. `manualTileId` is
  set when the loser is a manual link, which the client can offer to remove.
- `groups` is in display order. **`ungrouped`** (`builtin: true`) is always there, last,
  and never stored: it holds every tile no group has, new ones among them. Placing a tile
  in `null` or `"ungrouped"`, or deleting its group, returns it there.
- Placing a tile takes an optional `index` in the group, and appends it without one. A
  move within its own group is how tiles are reordered.
- Placements and overrides are metadata: one for a tile that does not exist is accepted
  and has no effect. In an override, a field left out stays as it is and `null` clears it.
- A manual link takes an absolute `http` or `https` URL only, because a tile is a link the
  user clicks.
