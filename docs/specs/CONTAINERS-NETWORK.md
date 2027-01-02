# Containers — networking

How a container gets its address, and how `.local` names are published and resolved. What
setup puts on the host for it is in [DEPLOYMENT.md](DEPLOYMENT.md).

## Networking

- **A container is a port on a host bridge**, as a VM's network card is, with its own MAC
  and an address from the LAN's DHCP server. It is reached at that address from the LAN
  and from the host. No port is published or mapped, and the image's exposed ports are
  information only.
- A new container's MAC is drawn at random among those no other container has. A MAC set
  by hand is the operator's to keep apart from the others.
- A new container joins the default bridge: `WISP_DEFAULT_BRIDGE`, else the one that holds
  the default route. For a VLAN, point it at a VLAN bridge; whether the host reaches it
  there depends on the host having an address on that VLAN.
- **The address follows the container's name.** The DHCP daemon identifies a container by
  its name, its network's and its interface's, not by its MAC. A stop and a delete give
  the lease back to the router, and a start asks again under the same identity: a router
  that keeps an address for a client it knows gives the same one.
- **The bridge is checked before the network is set up**, because the CNI plugin would
  create a missing one as an orphan.
- A namespace left from an earlier run is torn down first: its `eth0` would fail the new
  setup.
- **There is one way for each step, and no fallback.** The network's config is written by
  the `wisp-cni` helper on each call, never read from the host. A missing helper, plugin
  or resolver file fails the start with `CONTAINER_NETWORK_SETUP_FAILED` and says to run
  setup.
- **The record's address follows the network.** A start stores what DHCP gave. While the
  container runs, its addresses are read from `/proc`, every minute at least, and a new
  one is written to the record and announced. When another operation holds the container,
  it is announced all the same and written at a later read. Reading a container probes
  nothing.

## Local DNS (mDNS)

Publishing makes a container known as `<name>.local` on the LAN. Resolution lets a program
inside a container look up such names. They are independent: `localDns` turns only the
first on and off.

### Publishing

- **The name is published while the container runs with `localDns` on**, never from the
  record alone, which keeps the last address after a stop. The container's name is made
  into a DNS label: lowercase, anything else a `-`.
- **Both the IPv4 and the IPv6 address are published.** A resolver that asks for both
  waits out its whole timeout for one nobody answers.
- Services (`services[]`) are published under the same name, each on its own, so one goes
  without touching the rest.
- Publishing is best-effort: no container command fails because avahi is away.
- **Avahi restart recovery.** When avahi goes away, Wisp keeps what it published and
  publishes all of it again when avahi is back. A system bus that died is reopened the
  same way.
- A call to avahi has a time limit. A registration that ran into it is not tried again by
  itself: the container's next start, address change or Local DNS switch does it.
- **Stuck-probe recovery.** avahi 0.8 leaves a name unannounced for ever when an interface
  it was still probing on goes away. So after Wisp removes an interface itself (a
  container's, or a stopped VM's), it publishes again whatever is still probing. An
  interface removed outside Wisp is not covered.
- **Setup sets `publish-aaaa-on-ipv4=no` in avahi's config.** Without it avahi 0.8 renames
  the host to `<host>-2` when an address goes away during its probe
  ([avahi#117](https://github.com/avahi/avahi/issues/117)), and keeps that name until it
  is restarted. A VM that runs avahi needs the same line ([CLOUD-INIT.md](CLOUD-INIT.md)).

### Resolution

A small DNS server inside Wisp answers containers at `169.254.53.53`, port 53.
systemd-resolved cannot do it: its mDNS and avahi want the same port.

- **A container on a primary bridge uses it**, through a shared `resolv.conf` and a route
  to that address in its namespace. Without the route the query goes to the LAN's gateway
  and is lost.
- **On a VLAN bridge a container uses the host's own DNS servers** and resolves no
  `.local` name, since a bridge does not route to the address.
- Which of the two is decided by the bridge's name (`*.<n>`, `*-vlan<n>`), never by
  looking for the address: it can be away for a moment while the network is applied again,
  and the wrong file would stay for the container's whole run.
- **The address is on an interface of its own, `wisp-dns0`, never on the bridge**: there,
  applying the network again removes it or makes avahi rename the host. netplan declares
  it, so it is there before Wisp starts. A server that cannot bind it fails Wisp's start
  (`DNS_FORWARDER_UNAVAILABLE`).

What it answers:

| Query | Answer |
|-------|--------|
| A `.local` name Wisp publishes | Its addresses, from memory |
| The host's own `.local` name | The host's addresses on the default bridge, never a link-local one |
| Another `.local` name (A, AAAA) | What avahi finds on the LAN, or no address after a short wait. A link-local address is dropped |
| An address (PTR) | What avahi finds, else the upstream server |
| Anything else | The upstream server's answer, asked over the transport the query came on |

- A name that exists without an address of the family asked for is answered empty, at
  once.
- **The host's own name is avahi's**, followed when avahi changes it, not the system's
  hostname: after a conflict on the LAN the old name belongs to someone else. It is not
  asked of avahi, which stalls on it.
- The bridge whose addresses answer for the host is read when Wisp starts. The host's
  other interfaces are left out, because a container may not reach them.
- A VM's name is announced by its guest, so it is one of the LAN's names here
  ([VM-MANAGEMENT.md](VM-MANAGEMENT.md)).
- The upstream server is the first IPv4 one in the host's `/etc/resolv.conf`.
