# Wisp

Entry point for any coding agent working on this project.

**Read first:** this file; @docs/wisp.md (why the project exists, who uses it, where
it runs, the principles its design keeps); `docs/CODING-RULES.md`, how code is written;
`docs/TECH-STACK.md`, what it is built with; `docs/ARCHITECTURE.md`, its parts and what
flows between them; `docs/FRONTEND-RULES.md`, how UI code is written and the project's
design; `docs/PHONE-RULES.md`, what a phone adds; `docs/PRODUCTION.md`, what facing a
network adds.

Sections marked `[PROJECT]` are the project's own. The rest is shared with the template
this structure comes from.

## The user

Assume technical knowledge. Answer concisely and clearly, in plain English. Prefer lists
to long prose.

## Work

Do small work directly.

For the rest, talk it through with the user first. Give your own view of the request:
what it touches, and a better way if you see one. Where the work has several large parts,
agree the parts and their order, and build them one at a time. What is built is settled
in that conversation. Once a part is handed off it runs to its end.

As a step of an automated pipeline, the user is not there: the request and the docs are
the agreement. Decide what they leave open, and put in the report what you would have
asked.

For each part, on a branch, change the specs to describe the product as it will be, and
write a brief in `docs/features/`: what changes and what it is for. Describe behaviour and
leave the design decisions to the builder.

Hand the brief to one builder with a fresh context. The builder chooses the way and keeps
the docs true to what it built. A goal that cannot be met comes back to the user.

Hand the same brief to a reviewer with a fresh context. The review reports what a user
would hit and where the code departs from the project's rules. The builder fixes those.

Remove the brief, merge, and report: what was built, what was decided on the way, and what
else was found.

## Docs

The conversation is where things are agreed. The docs describe the project as it is, and
whoever changes the project keeps them true. `docs/wisp.md` is the user's and changes
at their word.

Write what is, in the present tense: git holds what was, and what was turned down is
written nowhere. Say a thing once: in the code
where the code can say it (a name, a type, a schema, a test), in a comment for what only
prose can say about that code, in a doc for what spans more code than its reader would
open.

- `docs/specs/<AREA>.md` — one area of the product from the outside: what a person using
  it, or a program depending on it, can rely on.
- `docs/ARCHITECTURE.md` — the parts and what flows between them.
- `docs/TECH-STACK.md` — what the project is built with.
- `docs/features/<name>.md` — the brief of work being built.
- `docs/BACKLOG.md` — what the user has put off, a title and a sentence each.
- `README.md` — what the project is, and how to install and run it.

## Git

- Commit each change when it works, with a conventional subject (`feat:`, `fix:`,
  `docs:`) and the reason for the change.
- Push when the user asks.

## Deploy `[PROJECT]`

A fix to deployment or setup lands in the code or in `scripts/`.

- How Wisp is installed, updated and released: `docs/PRODUCTION.md`, Deploys.
- `git push` goes to `cala`, the private remote. `github` takes releases only: a tag
  named `v*` pushed there runs the workflow that builds the release. Wisp takes no GitHub
  pull request.
- A release is the user's call, and gathers many changes: `scripts/release.sh`.
- `CHANGELOG.md` is updated before every push: a dated section at the top
  (`## YYYY-MM-DD`), entries grouped New Features and Bug Fixes, one line each. For a
  release it stays uncommitted, and `scripts/release.sh` folds it into the release commit.
