# Deployment

Installing Wisp, what setup makes of the host, and running it. Wisp runs on the host
itself, never in a container: one systemd service, whose Node process serves the API and
the built pages. An update from the UI is [UPDATES.md](UPDATES.md)'s; it runs the same
setup.

## Supported hosts

- **Debian or Ubuntu**, or a derivative that names one in `ID_LIKE`, with **systemd 254 or
  later**, which the unit's restart backoff needs.
- **The network run by netplan** with the networkd renderer, and an IPv4 default route,
  whose interface is the uplink. This holds for a host that has its bridge already, and at
  every update.
- **A bridge on the uplink**, which every VM and container joins. When the uplink is a
  bridge, setup uses it and leaves the network alone. Otherwise setup makes `br0`, on a
  plain Ethernet interface with DHCP or a static address, defined on its own. For any
  other uplink the operator makes the bridge with netplan and setup uses it.
- **KVM is optional.** Without `/dev/kvm` setup sets up everything all the same, so
  turning virtualization on later needs no second run. Its last lines say that VMs cannot
  run and how to turn it on.

**A refusal names what was found, with its code.** What it leaves depends on what was
running:

- **An install or a manual upgrade** refuses before it changes anything, so a Wisp that
  runs keeps running its release.
- **Setup checks again** once the new release is copied, before its own first change. A
  refusal there (`NETWORK_CHANGED_SINCE_ASKED` among them) leaves Wisp stopped with the
  new release in place, and the install is run again.
- **An update** meets the refusals only there, with Wisp stopped and the new release
  copied, and rolls back: the host stays on its release until the cause is fixed.
- `NETWORK_CHANGED_SINCE_PLAN` comes last, from the bridge step before it changes the
  network, with the rest of setup done.

`npm run check` keeps this table and the codes the scripts print in step.

| Code | Refused | What the operator does |
|---|---|---|
| `UNSUPPORTED_DISTRO` | Another distro | Use a supported host. |
| `SYSTEMD_TOO_OLD` | systemd older than 254 | Use a supported host. |
| `NO_DEFAULT_ROUTE` | No IPv4 default route | Give the host one. |
| `UPLINK_NOT_NETPLAN` | netplan with networkd does not run the uplink; the message names what does, where setup can tell | Run the uplink with netplan, renderer networkd. |
| `CLOUD_INIT_NETWORK` | Setup has to make the bridge, and cloud-init still manages the network | `echo "network: {config: disabled}" \| sudo tee /etc/cloud/cloud.cfg.d/99-disable-network-config.cfg`. The netplan file cloud-init wrote is then the operator's, and setup edits it like any other. |
| `UPLINK_BOND`, `UPLINK_WIFI`, `UPLINK_VLAN`, `UPLINK_NOT_ETHERNET` | The uplink is a bond, Wi-Fi, a VLAN, or not a physical Ethernet interface | Make the bridge with netplan. |
| `UPLINK_DEPENDENT` | Another netplan definition is built on the uplink: a VLAN, a tunnel, an SR-IOV function, a bond, a VRF | Make the bridge with netplan. |
| `UPLINK_NO_IPV4` | The uplink has no IPv4 address | Give it one. |
| `BRIDGE_NAME_TAKEN` | A `br0` exists that does not carry the uplink | Remove it, or make it the uplink's bridge with netplan. |
| `DHCP_NO_LEASE` | The uplink is on DHCP and has no lease | Let it get one (`networkctl renew <uplink>`). |
| `DHCP_LEASE_RECORD` | Before systemd 257: networkd's record of the lease is missing or names no client identifier | Renew the lease (`networkctl renew <uplink>`). |
| `DHCP_CLIENT_ID_TYPE` | The lease's client identifier is neither the hardware address nor a DUID | Make the bridge with netplan. |
| `DNS_PORT_TAKEN` | Another DNS server holds port 53 of `169.254.53.53` or of every IPv4 address | Bind it to the addresses it serves. `[::]:53` for IPv6 alone is no conflict. |
| `NETPLAN_REJECTED` | netplan rejects the host's own configuration; the message quotes it | Correct it until `netplan generate` accepts it. |
| `NETPLAN_DNS_STUB` | netplan rejects the configuration with the container DNS stub's file added, or a `wisp-dns0` that is not a dummy device exists | Remove that definition or device, or use a netplan that has `dummy-devices`. |
| `NETPLAN_NOT_APPLIED` | The uplink's bridge is defined but not live, or live but not defined | Defined but not live: `netplan apply`, or first put back the original ([The bridge](#the-bridge)). Live but not defined: `netplan apply; ip link delete br0 2>/dev/null \|\| true`, and setup then makes the bridge. |
| `NETPLAN_NO_DEFINITION` | netplan has no definition for the uplink | Define it in a file of your own under `/etc/netplan`. |
| `NETPLAN_OUTSIDE_ETC` | The uplink's definition is in a file outside `/etc/netplan` | Define it in a file of your own under `/etc/netplan`. |
| `NETPLAN_LINK_FILE` | The definition's file is a symbolic link | Make it the file itself. |
| `NETPLAN_SETTING` | The uplink's definition matches more than the uplink, names another renderer, or has a key setup can neither move to the bridge nor keep on the port | For the match: match the uplink alone, by name. Otherwise make the bridge with netplan. |
| `NETPLAN_SHARED` | The definition's file shares a definition with another netplan file, which an edit would merge | Make the bridge with netplan. |
| `NETPLAN_MERGED` | netplan rejects setup's edits, or another file adds to the uplink or the bridge | Make the bridge with netplan. |
| `NETPLAN_DROPINS` | networkd runs the uplink from netplan's unit with drop-ins | Put their settings in the netplan definition. |
| `NETWORKD_SECOND_FILE` | A `.network` file other than netplan's could take the uplink; one whose name sorts after netplan's never does | Make it match only other interfaces, or remove it. |
| `NETWORK_CHANGED_SINCE_ASKED` | The network changed after the install asked its question | Run the install again. |
| `NETWORK_CHANGED_SINCE_PLAN` | Something the plan read changed while setup ran | Run setup again. |

## Install

On the host, as the user Wisp will run as (not root), with sudo:

```
tar -xzf wisp-<version>.tar.gz
cd wisp
./scripts/install.sh [install-dir] [--server-name NAME]
```

From a development machine, `scripts/push.sh user@host /opt/wisp` stages the same tarball
and runs the same installer on the host. Hosts never build; a fresh one needs only ssh,
sudo and `tar`.

- The install folder is `/opt/wisp` unless named. It is missing, empty or a Wisp install,
  and apart from Wisp's data folders.
- **Everything is asked before anything changes**, and only what is missing: sudo's
  password, a server name and a Wisp password, and one confirmation when a bridge has to
  be made. Declining the bridge ends the install with nothing changed.
- **With no terminal**, sudo must need no password, the Wisp password is one line on
  stdin, the server name is `--server-name` or the host's name, and the bridge is made
  without asking.
- After the questions it works to the end by itself: a dropped connection or Ctrl-C stops
  only the following of its log.
- **An install has no rollback.** When it fails, Wisp is stopped with the new release in
  place; run the install again.
- The log is `/tmp/wisp-install.<id>.log`. It goes after a success that was followed to
  the end, and is kept and named otherwise.
- One install, update or setup runs at a time (`/run/wisp.lock`).

## Setup

```
sudo <install-dir>/scripts/linux/setup/common-steps.sh <install-dir> <deploy-user>
```

The one list of steps that an install and every update run, and the repair for a host that
lost a piece. The steps are in that script.

- Each step checks first and changes only what is missing, so a second run changes
  nothing. A step that fails ends the run with its name.
- The first step works out the network's plan and makes the refusals above. The bridge is
  made last.
- A stop ends setup promptly, but never cuts short the bridge being applied or undone.
- libvirt's default NAT network is stopped and no longer starts by itself.
- The disk images in Wisp's VM folder become group-writable for the hypervisor's group,
  and a stopped VM's return to the deploy user
  ([VM-MANAGEMENT.md](VM-MANAGEMENT.md#disk-image-modes)). One that cannot be changed is
  named and left.

**The container DNS stub** is a dummy device, `wisp-dns0`, defined in
`/etc/netplan/90-wisp-dns0.yaml`, so it exists at every boot before Wisp starts. Why it is
there: [CONTAINERS-NETWORK.md](CONTAINERS-NETWORK.md#local-dns-mdns). Setup brings it up
without `netplan apply`, and reloads networkd only when nothing less works, since a reload
reconfigures every link and the bridge's DHCP lease with it.

## The bridge

**What it keeps.**

- `br0` takes the uplink's hardware address and its whole addressing. On DHCP it sends the
  same client identifier, so the host keeps its lease; a static address moves with its
  routes, gateways and name servers. The uplink becomes its port, with its link settings.
- IPv6 addresses learned from DHCPv6 or router advertisements can change.
- The bridge has the uplink's MTU set on itself, so a port that joins with another MTU
  does not lower it.

**One definition.** The bridge and its port are in the operator's own netplan file, the
one that defined the uplink, and nowhere else, so later edits there still count. netplan
rewrites that file whole: comments and key order are lost. With a DUID identity, one
networkd drop-in beside it holds what netplan has no key for.

**Checked, or undone.** After the apply the step checks that the bridge holds what the
uplink held. A failed check or a stop puts the original back and applies it, and the step
says whether the uplink has its addresses again. Then it waits for the container DNS stub,
which an apply can drop. When the stub does not come back, the step fails but the bridge
stays: `networkctl reconfigure wisp-dns0`.

**The client identifier before systemd 257** is read from networkd's own lease record,
`/run/systemd/netif/leases/`, because `networkctl` leaves it out of its JSON there.

**The original is kept** in `/var/lib/wisp/network-before-bridge/<UTC time>/etc/netplan/`
before the first change, and stays after a success.

**A step that was killed** (a power cut) is not resumed: the next run plans from the host
as it finds it. A bridge left half made is refused with `NETPLAN_NOT_APPLIED`, whose row
says what to run.

**A host left unreachable** is put back at the console, as root:

1. `cp -a /var/lib/wisp/network-before-bridge/<newest>/etc/netplan/<file> /etc/netplan/`
2. `rm -f /etc/systemd/network/10-netplan-br0.network.d/50-wisp-dhcp-identity.conf`
3. `ip link delete br0 2>/dev/null || true`
4. `netplan apply`

The next run of setup makes the bridge again.

## Manual upgrade

Run the new release's installer over the install, from its tarball or with
`scripts/push.sh`. It asks only for what is missing, keeps `config/`, runs setup and
restarts Wisp; the workloads keep running.

A host on v2.8.0-beta.1 or older comes to a later release this way, once
([README](../../README.md#updating)).

## Operating Wisp

```
<install-dir>/scripts/wispctl.sh svc start|stop|restart|logs
<install-dir>/scripts/wispctl.sh password --force              # set a new password, for the next start
```

- `svc start` and `svc restart` wait until Wisp is ready, and print its last log lines
  when it fails.
- The unit is `wisp.service`, rendered by setup from `systemd/linux/`. When it counts as
  started, and how a failed start is retried: [UPDATES.md](UPDATES.md#health-gated-start).
- **It listens on every IPv4 address of the host**, on `WISP_PORT` (8080), in plain HTTP.
  A proxy in front does not close that port. Setting up a proxy:
  [CONFIGURATION.md](CONFIGURATION.md#reverse-proxy--https-trustedproxies).
- An update's own steps are in `journalctl -u wisp-updater.service`.
- The pages and the login load without a session; the API asks for one. A path that is no
  file answers the app's page, so a deep link survives a refresh, except under `/api`,
  `/ws`, `/assets/` and `/vendor/`, where a miss is a 404.

## Development

The backend and the Vite dev server run on the same machine; the commands are in the
[README](../../README.md). In development the backend listens on `127.0.0.1` only and lets
the dev server's origin in. On macOS it runs stub managers, so what touches libvirt,
containerd or the network is verified on a Linux host through `scripts/push.sh`.

## The helpers

The backend is unprivileged. What needs root goes through the `wisp-*` scripts of
`backend/scripts/`, whose headers state their calls and rules.

- Setup installs each at `/usr/local/bin/<name>` with one sudo rule for the deploy user.
  The backend calls it there and nowhere else, through one runner
  (`lib/base/privileged.js`), with `sudo -n` and a time bound.
- **Every `wisp-*` name in `/usr/local/bin` and `/etc/sudoers.d` is setup's.** Each run
  installs this release's set and removes any other, a file of your own with that prefix
  included. So a rollback also removes what the failed release added.
- `wisp-updater` is installed with them, but `wisp-updater.service` runs it, not the
  backend.
- **When one does not work**, the error says whether it is missing, refused by sudo,
  failed (with its own line) or ran out of time. Missing or refused: run [setup](#setup).
  By hand, as the deploy user: `sudo -n /usr/local/bin/wisp-dmidecode`.
- When containers get no network, check too that `/opt/cni/bin/bridge` and
  `/opt/cni/bin/dhcp` exist, that `cni-dhcp.service` is active and that the container's
  bridge exists on the host.
