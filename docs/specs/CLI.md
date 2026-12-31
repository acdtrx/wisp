# The `wisp` CLI

`wisp` is a command-line client of Wisp's REST API, for coding agents and for the user at
a terminal: one static binary with nothing to install beside it. The server-side tool that
manages an install, `wispctl`, is another program ([DEPLOYMENT.md](DEPLOYMENT.md)).

Its commands, their arguments and flags are in `wisp help`
(`cli/internal/cmd/commands.go`), which is what an agent learns the CLI from: no command,
flag or argument exists outside it, and each has an example.

## Principles

- **A client of the REST API, and nothing else.** Every command is one or a few requests
  any HTTP client could send with the same token. The CLI holds no rule of its own about
  what is allowed: the token's scope decides ([AUTH.md](AUTH.md)), and a refusal is the
  server's, printed as it came.
- **Served by the Wisp it talks to.** A Wisp carries the CLI of its own version for every
  platform, so installing and updating need no internet and the two always match.
- **The server does the joining.** A command answers a whole question, and does not mirror
  the API route by route. Where a question needs facts from several places the API has a
  read that joins them, so `--json` is the server's answer and any other client gets the
  same.
- **What an `agent` token cannot do has no command.** A runner is defined and run, never
  deleted; a VM is started and stopped, never created or edited; the host is only read. An
  `admin` token widens what the same commands may touch, not the list of commands.
- **One command reads a container and one changes it**, its env and mounts included: there
  is no group of commands per part of a container.

## Getting it

- Wisp serves the CLI under `/api/cli`, to anyone who can reach it: the version and
  platforms, a binary per platform, and an install script for macOS and Linux and one for
  Windows. The files hold no secret and are the same on every Wisp of a version. The
  platforms are those of `cli/platforms`; a development checkout carries no binary
  (`CLI_NOT_AVAILABLE`).
- Installing is one line, shown with a copy action in **Host → App Config → API tokens**:
  `curl -fsSL <url>/api/cli/install.sh | sh`, or `irm <url>/api/cli/install.ps1 | iex` on
  Windows. `<url>` is the advertised URL when one is set ([SETTINGS.md](SETTINGS.md)),
  else the address the request came to.
- The script takes the binary from the Wisp that served it and puts it in the user's own
  programs folder (`~/.local/bin/wisp`; `%LocalAppData%\Programs\wisp\wisp.exe`), with no
  root.

## Signing in

The CLI needs a Wisp's address and an API token. It takes them from the first of: the
profile `--profile` names; `WISP_URL` with `WISP_TOKEN`; the default profile.

- **A profile** is a name for one Wisp, its address and a token. Profiles live in one file
  the CLI writes, `config.json` in `$XDG_CONFIG_HOME/wisp/` (by default `~/.config/wisp/`)
  or `%AppData%\wisp\`, mode `0600` in a `0700` folder. The first one saved becomes the
  default.
- **The environment's two variables** need no file at all: for an agent's sandbox, or CI.
  One without the other is an error, never a fall back to a profile.
- **The token is never a command's argument**, so it stays out of the shell's history and
  the process list: `login` asks for it with the typing hidden, or reads it from standard
  input. `profiles` shows its scope, never the token.
- `login` checks that the address is a Wisp before it sends the token there, then checks
  the token before it saves the profile.
- `logout` removes the profile; the token stays valid until it is revoked on the server.
- **No redirect is followed.** Wisp's API sends none, so an answer that redirects is not a
  Wisp, and the token never follows one to another address. An `https` address is checked
  against the system's certificate authorities; an `http` one is taken as it is, for the
  LAN.

## Version check

- The CLI sends its version with every request, and a Wisp of another version refuses it
  before anything runs ([API.md](API.md#requests)).
- **`wisp update`** downloads this platform's binary from the profile's Wisp, runs it to
  check that it is the CLI of that Wisp's version, and replaces itself with it. The old
  binary stays when anything fails.
- **The check comes after the token's**, so a refusal for the version means the token was
  accepted. `login` against a Wisp of another version therefore saves the profile and says
  to run `wisp update`: a CLI can always sign in to fetch the right binary.
- Two Wisps on two versions take a `wisp update` when switching between them.

## Behaviour every command shares

- **Output** is text laid out for reading. On a command that prints what the API sent,
  `--json` prints the API's own JSON, unchanged. What a command prints is on standard
  output; progress and errors are on standard error.
- **A command that starts a job waits for it**, printing its progress, and ends with its
  result or its error. `--no-wait` prints the job's id and ends at once. An interrupt
  (Ctrl-C) ends the wait, never the job.
- **An error** the API sent is one line, its code and its message; with `--json` it is the
  error body.
- **Exit codes:** `0` done; `1` the request or the job failed; `2` the command line was
  wrong, and nothing was sent.
- **Nothing waits forever:** a request that gets no answer, and a stream or an upload that
  stops moving, end with an error after a bound.

## Changing a container

- `containers set` adds mounts and never removes or edits one: a name that exists is the
  server's refusal. It may send several requests, the settings and env first, then each
  mount. The first that fails ends the command, which says what was saved before it.
  `containers create` sends one request whatever it carries.
- `containers upload` of a folder or a zip **replaces the mount's content**. A folder is
  zipped as it is sent, a link to a file as that file.

## Starting a run

- `runners run` ends when the run is named, and prints the name: a run can last hours.
  `--wait` ends when the run does and prints its record; `--follow` prints its log too.
  With either, the exit code is `0` only for a run that exited with `0`, and an interrupt
  ends the wait, never the run.
- A follow goes on across a restart of Wisp, which ends its stream and leaves the run on.
- `--folder` and `--file` fill the runner's folders, in the order the flags are given: a
  `--file` after its folder's `--folder` replaces the archive's file. A folder of this
  machine is archived as it is sent, with nothing written here; its links stay links,
  unlike an upload's to a container.
- `runners stop` ends once the run is asked to stop: the run's record says when it has
  ended.
