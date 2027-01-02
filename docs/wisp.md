# Wisp

Why Wisp exists, who uses it, where it runs, and the principles its design keeps. What it
does is in [`docs/specs/`](specs/).

## What it is

Wisp manages the workloads of one Linux server from a web browser: QEMU/KVM virtual
machines through libvirt, OCI containers on containerd, and runners, which are images run
on demand to their end. It exists so that one person can run a home or small-office
server without a cluster manager's weight and without a terminal.

## Who uses it

- **One operator**: a homelab user, a prosumer or the administrator of a small team,
  occasional or experienced. There is one identity; single sign-on is another way for
  that same person to sign in.
- **The operator's programs**: coding agents and scripts, through the MCP endpoint, the
  `wisp` CLI and API tokens, each with a scope the operator gave it.

## Where it runs

On the server it manages: a Debian or Ubuntu host, as a systemd service, never in a
container. It is reached from the same network, from a desktop browser and from a phone.

## Principles

- **Minimal, uncluttered UI.** Every screen earns its elements.
- **It installs and updates itself.** Installing, updating and running Wisp takes no
  manual server surgery: setup scripts, self-update from releases, one service. A fix
  lands in the app or in its install pipeline.
- **The server runs complete on its own.** The browser is a window onto it: a refresh, a
  second device or no client at all leaves the server's state and its running operations
  as they are.
- **Self-contained.** Every script, style and library is bundled or vendored and served
  by Wisp, which works in full with no internet access after installation.
- **A workload is a machine on the LAN.** Each VM, container and run has its own address
  there, with no NAT and no port mapping between it and the network. A container and a
  run also get a `.local` name; a VM's guest announces its own.
- **Wisp manages what it made.** A workload is created and changed through Wisp. What
  Wisp did not write, and cannot read as one of its own features, is refused or shown as
  broken with the reason: it is not adopted, repaired or kept. A state that only a file
  changed by hand or another tool can produce gets that guard, and nothing more is built
  for it.
- **One host.** Wisp manages the machine it is installed on. Another Wisp on the LAN is a
  link to follow, and manages its own host.
- **Local VM disks.** A VM's disks are on the host's own storage. Network shares hold
  backups, container mounts and files.
- **Consoles in the browser.** A VM's screen and a container's shell open in the page,
  with no client software.
