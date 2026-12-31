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

## Working in this tree

Several agents work here at once: change only the files you were given, and leave the
commits to whoever handed you the brief.

Report, for each file, its length before and after; each place where a spec and the code
disagreed; each fact left out on a judgment call that neither the code nor a doc now
holds; each file renamed or removed; and what else was found.
