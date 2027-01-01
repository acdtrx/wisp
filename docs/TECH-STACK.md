# Tech Stack

> What Wisp is built with.

## Server

- **Node.js 26 or later, ESM, plain JavaScript, not TypeScript**, with npm. The backend has no build step
  and no native dependency, so a host installs it with `npm ci` alone.
- **Fastify and its official plugins**, with **pino** for logging.
- **Schema validation: JSON Schema with ajv**, one validator for every route's input and
  every MCP tool's arguments. Unknown keys are refused, and JSON is not coerced. Route
  **response schemas are authoritative** for serialized output: a field the schema lacks
  is dropped, and a `null` it does not allow becomes an empty value.
- **libvirt over DBus** (`dbus-next`), its domain XML through `fast-xml-parser`;
  **containerd over gRPC** (`@grpc/grpc-js`); **avahi over DBus**.
- **No database**: state is libvirt's domain XML and JSON files (`ARCHITECTURE.md`,
  State).
- **SSE** for server→client updates, **WebSockets** for the consoles.
- **Written here on Node's built-ins**, with no library: the browser sessions, single
  sign-on (OIDC), the MCP endpoint, the certificate authority's protocol (ACME), version
  comparison, and the reading of `runtime.env`.
- **Command-line tools**, where Node has no practical alternative: `qemu-img`, `cp`
  (reflink copies), `cloud-localds` or `genisoimage`, `openssl passwd`, `xz`, `tar`,
  `unzip`, `mkfifo`, `systemd-notify`, and through `sudo` the privileged helpers
  ([`specs/DEPLOYMENT.md`](specs/DEPLOYMENT.md), The helpers) and the updater's unit. The
  macOS stubs also read `system_profiler`, `vm_stat` and `sysctl`. A new one is the
  user's decision.

## Client

- **React, Vite, Tailwind CSS, zustand, react-router (declarative), lucide-react**, native
  `fetch`. Every component is Wisp's own.
- Design tokens (`FRONTEND-RULES.md`) are CSS custom properties in Tailwind's `@theme`.
- Streams are read by one client of Wisp's own on `fetch`: `EventSource` hides the
  keepalives and the status of a refusal.
- **marked** with **dompurify** and **@tailwindcss/typography** render the release notes.
- **noVNC**, vendored as source at a pinned version by `scripts/vendor-novnc.sh`, since
  its npm package cannot be bundled; **@xterm/xterm** for container shells.
- A hand-written service worker, its list of files made at build time.

## The CLI

- **Go, the version `cli/go.mod` names, standard library only**: one static, cgo-free
  binary for each platform in `cli/platforms`, since a machine an agent works on often has
  no Node. Nothing on the server is Go.
- Subcommands are dispatched by hand. The config file is JSON: the CLI alone writes it.
- The binary carries the version of the root `package.json`, stamped at build by
  `scripts/stage-release.sh`.

## Install and setup

- **bash** for the installer, setup, the updater and the privileged helpers.
- **Python 3** for setup's reading of the network's and libvirt's configuration, because a
  fresh host has no Node: the standard library, with `netplan` and PyYAML, which
  netplan.io brings.
- **systemd** runs Wisp on the host itself: Wisp is the platform containers deploy onto.

## Testing & lint

- `npm run check` runs the checks (`scripts/check.mjs` lists them), and the release runs
  it too. It does not build the frontend, and only that build finds an import missing in
  the client: `npm run build` in `frontend/` has to pass too. A check's allowances are
  reviewed lines in that check's own list.
- Unit tests: `node:test` for the backend, the client and the helpers, with Node's module
  mocks for what a test stands in; `unittest` for setup's Python; `go test -race` for the
  CLI.
- **No test runs against a real libvirt or containerd**: the managers' tests fake both.
  Try a change to them on a Linux host (`PRODUCTION.md`, Deploys). On macOS the backend
  runs stubs, enough for the host pages and the client.
- Lint: **ESLint**, correctness rules only, with two rules of Wisp's own
  (`scripts/eslint-rules/`); **shellcheck**, installed on the machine at the version the
  release workflow pins; `gofmt`, `go vet` and **staticcheck** for the CLI; and Node
  scripts for the rest (`scripts/check-*.mjs`).

## Dependencies

- Use the platform and the framework before a library.
- A new dependency is the user's decision: propose it with what it saves.
- Each piece of the stack comes in at its latest stable version, looked up when it is
  added.

Each inventory line: what it is for, and what it saves. The versions are in each
`package.json`.

### Inventory

Repo root, development only:

- `eslint`, `eslint-plugin-react-hooks`, `globals` — lint, and the names of the browser's
  and Node's globals.

Backend:

- `fastify`, with `@fastify/multipart` (streamed uploads), `@fastify/static` (the client),
  `@fastify/websocket` (the consoles), `@fastify/cors` (development only).
- `ajv` — the one validator, at the major version Fastify bundles, so that routes and MCP
  tools share it.
- `dbus-next` — DBus in pure JavaScript, which saves native libvirt bindings.
- `fast-xml-parser` — reads and writes domain XML.
- `@grpc/grpc-js`, `@grpc/proto-loader` — containerd's API. `protobufjs` — the `Any`
  fields of its transfer API, which the loader cannot encode.
- `undici` — outbound HTTP pinned to the address that was checked, through its `Agent`,
  which Node does not export.
- `js-yaml` — writes cloud-init's YAML with user text safely quoted.
- `pino-pretty` — readable logs in development.

Client:

- `react`, `react-dom`, `react-router-dom`, `zustand`, `lucide-react`.
  `react-router-dom` is at 7; its successor is the package `react-router` 8, to move to
  with the next work on routing.
- `marked`, `dompurify` — release notes to safe HTML.
- `@xterm/xterm`, `@xterm/addon-fit` — the terminal and its fit to the page.
- `vite`, `@vitejs/plugin-react`, `tailwindcss`, `@tailwindcss/vite`,
  `@tailwindcss/typography` — the build. `npm audit` reports typography's pinned
  `postcss-selector-parser`; it reads only Wisp's own CSS, at build time.

On the host, installed by setup (`scripts/linux/setup/packages.sh`, `cni.sh`):

- QEMU, OVMF, swtpm, libvirt with `libvirt-dbus` — VMs, UEFI and the TPM.
- containerd 2 from Docker's repository, and the CNI plugins — containers and their
  network.
- Node.js from NodeSource's repository.
- `avahi-daemon` — `.local` names.
- `cloud-image-utils`, `genisoimage` — first boot setup's ISO.
- `cifs-utils` — SMB shares. `smartmontools`, `dmidecode`, `hwdata` — disk health, memory
  modules, the names of PCI and USB devices.
- `unzip` — zip uploads. `rsync` — the updater's copy of the install and its way back.
