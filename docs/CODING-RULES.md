# Coding Rules

Build each change as if the code had been designed for it. Where a change does not fit
the code, reshape the code until it does. Keep one place for each thing, so the next
change is made in one place.

- Organise code by purpose: a function or module serves one purpose in the domain, and
  call sites share code when they share a purpose.
- Read a structured format with a parser built for that format.
- Read each value from where its format puts it, and fail visibly when it is not there.
  Config with an unknown key or a wrong type fails at startup.
- Give errors a stable code and a message, in one shape across the application.
- Reach an external system through the one subsystem that owns it.
- Validate input at the boundary, with the project's one schema mechanism.
- A secret travels by stdin, environment, header or cookie, and appears in no command
  line, URL, log or error text.
- Stream data through where it can be streamed.
- Keep stored data in one shape, the current one. Before the first production
  deployment a change of shape starts from empty data; from then on a migration brings
  the stored data to it.
- Store timestamps in UTC, as ISO-8601 strings.
- A test proves one thing a user or caller can observe, through the surface they use. It
  changes when behaviour changes and stands when code is rearranged.
- A comment says what the code cannot.

## Language rules `[PROJECT]`

### Every language

- Give every outbound request, subprocess and wait a time limit chosen for what it does.
  Where the work shows progress (output, bytes moved, events), limit the time without
  progress; elsewhere limit the whole.

### Go

- Keep the code lint-clean (`TECH-STACK.md`, The CLI).
- Make an error that callers branch on a typed error or a sentinel value.
- Give every goroutine an owner that can stop it and waits for it. The exception is a
  read of standard input or of a file the user named, which cannot be interrupted on
  every platform: when its time limit runs out it is left behind and the program ends
  with the error.
- Keep package-level variables to constant-like data: lookup tables, sentinel errors,
  the build version. Pass mutable state in; `main` builds the graph.
- Put platform-specific code behind **build-tagged files** (`x_windows.go` /
  `x_unix.go`).

### Shell

- In a script that acts on a stop signal, run in the background, and wait for, whatever
  can outlast the time it has to stop: bash runs a trap only once the foreground command
  has ended.
- Write a privileged helper (`backend/scripts/wisp-*`, run as root through `sudo`) on
  `wisp-helper-lib.sh`, which holds the exit codes, the refusals, the time limits and the
  path checks they share.
  - Defend it against data (a name, a path or an ID that arrives in an argument), not
    against the service user, who is root's equal by design.
  - Call it as `wisp-<name> <subcommand> <arguments in order>`, with no flags. Nothing
    in the environment chooses what it acts on.
  - Check the form of every argument before running anything, then look at what the
    arguments name.
  - Print the answer alone on stdout. A read that failed is an error, never an empty
    answer, and a change that did not happen is never a success.
  - Set the backend's time limit for the call above the helper's own worst case.
  - Test each of its refusals (`backend/scripts/test/`).

## Prompts

In Wisp this is the text of the MCP server: its instructions and its tools' descriptions
and refusals (`backend/src/lib/mcp/`).

- **Write it in the imperative, concisely**: say what to do, in the shortest wording that
  keeps the meaning. Rule something out only where the model would otherwise do it.
- **Prompt fixes generalize.** When a prompt, skill or fragment produces a wrong output in
  a tested case, improve the general definition or accept the variance; never add an
  exception targeting exactly the observed case. A rule per failure is overfit teaching.
- **A rejection says what to do instead**: in a message a model reads when its call
  fails, name the step that works.
