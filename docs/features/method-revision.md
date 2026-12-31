# Docs and comments in the form AGENTS.md describes

The project's docs and code comments take the form `AGENTS.md`, Docs, describes. Nothing
the product does changes: in code, only comment lines change.

It is for the next reader. An agent copies what the files it reads already do, so specs
that carry dates, history and rejected options, and restate the code, are copied into
every new one. At 7,600 lines the specs are also too long to read whole.

## Specs (`docs/specs/`)

Each file describes one area of the product from the outside: what a person using it, or
a program depending on it (an API client, the CLI, an MCP client, a backup archive, a
host's config files), can rely on.

- It says what is, in the present tense. It has no date, no "settled" or "amended", no
  account of how a thing came to be, and no option that was turned down.
- What the code states is left to the code: a field list, a type, a limit, a route's
  shape its schema holds, an error code the registry holds. The spec names where that is,
  once.
- A reason is one clause, where a reader would otherwise undo the choice.
- A fact has one home. Another file points to it.
- A fact about the inside stays where someone changing the area needs it and neither the
  code nor another doc says it: a rule that spans several modules, a trap.
- The code is the truth. Where a spec and the code disagree, the spec changes.
- It names no numbered section of `CODING-RULES.md`, which has none any more, and no
  plan, review or feature file.
- Two files that say the same thing become one, and a file whose whole content the code
  states goes. References to a renamed or removed file are fixed once every area is done.

`docs/specs/CONTAINERS-CONFIG.md` in this tree is already in this form, 71 lines against
the 244 of `git show main:docs/specs/CONTAINERS-CONFIG.md`. Three files rewritten as a
trial came to about a quarter of their length; that is what happened, and no target.

## Code comments

- A comment says what the code cannot. It has no date, no history, no
  `CODING-RULES §N`, and no pointer to a plan, a review or a feature file.
- A comment block of ten lines or more is cut to what a reader of that code needs. What
  spans more than that code is in a spec or in `docs/ARCHITECTURE.md`, and the comment
  points there.
- `npm run check` passes.

## Rule files

The old files mix the earlier template's text with Wisp's own ("Applied:" lines,
`[PROJECT]` marks). The template's present text replaces the earlier one, as written in
`~/projects/claude-template` (`template/`, `optional/`, and `stacks/node-webapp/` for the
shape of the two stack files). `AGENTS.md` and `CLAUDE.md` are done.

Wisp's own text stays where Wisp does something the shared rules do not say and the code
does not show, or departs from a shared rule. A check that fails shows a rule; so does
the one helper every caller uses. What stays goes in the file its kind belongs to, said
once, in the imperative, in the shortest wording that keeps the meaning, with no section
number, no "Applied:" and no date.

- `docs/CODING-RULES.md` — the template's text, then Wisp's language rules (JavaScript,
  Go, shell) and the template's Prompts section, which Wisp takes for its MCP text.
- `docs/FRONTEND-RULES.md` — the template's text, then Wisp's design: its tokens,
  typefaces and screens.
- `docs/PRODUCTION.md` — the template's Security text; Wisp's Backups and Deploys stay
  its own.
- `docs/TECH-STACK.md` — what Wisp is built with: runtimes, frameworks, libraries, tools,
  formats, the checks, how a library is added, the dependency inventory. It says what is
  used, and the code says how each piece is configured.
- `docs/ARCHITECTURE.md` — the parts and what flows between them, one level above the
  code: how it runs, where state lives, the subsystems and their boundaries, the repo
  layout, data flow and transport.
- `README.md` — what Wisp is, how to install and run it, and the development commands
  the earlier `AGENTS.md` held (`git show main:AGENTS.md`, Project Facts).
- `docs/BACKLOG.md` — the template's header, and each open entry as a bolded title and a
  sentence. Every entry is the user's and stays; one whose work the code shows done goes.
- `docs/reviews/` goes: git holds what was.
- `docs/wisp.md` is the user's and is left as it is. The report proposes what it should
  gain or lose.

The report also lists each rule of Wisp's that was left out, with where the code shows
it, and each that moved, with where to.

Three kinds of comment stay as they are, whatever their length:

- **A directive a tool reads**: a shebang, `# shellcheck shell=bash`, a Go build tag or
  `//go:` line, a JSDoc type an import or a check relies on. ESLint's rule for a handler
  that drops its error wants the comment that says why.
- **A file's contract**: how a script or a helper is called and what it answers, what a
  module exports, what a check enforces. The specs now point to these headers for the
  detail they no longer hold; a header loses its dates and history and keeps the rest.
- **A reason**: why the code is this way where it would otherwise be undone.

A comment that names a doc names one that exists, and a heading that exists in it. The
specs were rewritten: `USB.md` is in `VM-MANAGEMENT.md`, `noVNC.md` in `CONSOLE.md`,
`API-LIBRARY.md` in `IMAGE-LIBRARY.md`, `API-AUTH.md` in `AUTH.md`, `API-BACKUPS.md` in
`BACKUPS.md`, and most headings changed. The rule files have no numbered sections, and
`FRONTEND-RULES.md` keeps only Look, Data, Errors, Buttons, Cards and rows, and Modal form
editor under Design. A fact the docs no longer hold stays in its comment.

Comments the rewrite found stale against the code, to correct where they are:

- `lib/oidc.js` header: the operator fetch is in `lib/outbound`, not `lib/downloads`.
- `frontend/src/api/events.js` JSDoc gives error frames a `code` key they do not have;
  `frontend/src/api/client.js` has a doubled doc comment above `LOGIN_NOTICE_KEY`.
- `routes/events.js`, the comment on `/events`, tells history.
- `lib/mdns/linux/forwarder.js` header: a failed bind throws `DNS_FORWARDER_UNAVAILABLE`;
  it is not logged and passed over.
- `containerManagerNetwork.js`: setup declares the stub address; it is not asserted at
  every start. `containerManagerRename.js`: `workloadFollowUps.js` moves the section
  assignments, not the route layer.
- `lib/containerApps/appRegistry.js` header omits `getMountRenames`, `getPublishedLinks`,
  `usesHostCertificate` and the `defaultServices` flag, and nothing says what
  `generateDerivedConfig` returns. `CUSTOM-APPS.md` points to this header.
- `tinySamba.js`, `netbiosFromContainerName`: the comment quotes an old name pattern.
- `storage/linux/smbMount.js` and `diskMount.js` describe an old config format and old
  subcommands; the `DetectedDisk` comment names `getDetectedDisks()`, which does not
  exist; the callback-type comment in `diskMonitor.js` is out of date.
- `wisp-mount`, `wisp-os-update`, `smbMount.js`, `diskMount.js`, `host/linux/osUpdates.js`
  call their time limits "contracts in" a spec that now leaves the numbers to them: they
  keep the numbers and the reasons and stop pointing there.
- `frontend/src/components/runner/runText.js`: the doc comment of `runsOnText` is stranded
  above `lastEndedRun`. `containerForms.js` header: an unchanged limit sent again marks no
  restart. `VmDisksGroup`'s comment says "Edit size and bus"; the bus is only shown.
- `frontend/src/index.css` says the palette and its ratios are mirrored in
  FRONTEND-RULES; the values are in `index.css` alone.

## Working in this tree

Several agents work here at once: change only the files you were given, and leave the
commits to whoever handed you the brief.

Report, for each file, its length before and after; each place where a spec and the code
disagreed; each fact left out on a judgment call that neither the code nor a doc now
holds; each file renamed or removed; and what else was found.
