# LAN discovery

Wisps on one network find each other over mDNS. Each announces a `_wisp._tcp` service and
browses for the others, which the top bar lists beside the server's name
([UI.md](UI.md#top-bar)). The setting that turns it off, and the advertised URL:
[SETTINGS.md](SETTINGS.md#lan-discovery-and-the-advertised-url).

## Announcement

- The instance name is the host's short name, which is unique on a LAN by mDNS convention.
  It is not the server name: that is "My Server" on every new install and would collide.
- The TXT record carries `url`, `name` (the server name) and `version`. Any device on the
  LAN can read them.
- **`url` is the address to open**, not the SRV host and port, which a browser cannot
  reach behind a reverse proxy.
- The service is announced again only when a save sends the server name, the advertised
  URL or the switch: each time is a goodbye and a new announcement on the wire. Turning
  discovery off withdraws the service, and the other Wisps drop it within seconds.
- Discovery is best-effort and never delays the start: without avahi there is no
  announcement and no peer. On macOS (development) there is neither.

## Peers

- A peer seen on several interfaces is one peer, gone when its last sighting is.
- **A peer is resolved for as long as it is listed**, not once: a peer that changes its
  URL, name or version updates its records in place, and a browser is told of nothing
  else.
- When avahi or the system bus comes back after a restart, the announcement is made again
  and the list is learned anew.
- This host's own service is left out, by avahi's mark and by its instance name, which
  also covers networks that reflect mDNS. A second Wisp on the same host is left out with
  it: a host runs one.
- **A peer's `url` is untrusted input** that becomes a link in a signed-in page, so only
  an `http` or `https` URL is taken. Otherwise the link is made from the SRV record, and a
  peer with neither is dropped.
- A peer with no `name` shows its instance name; one with no `version` has `null`.

## Limits

Two hosts with the same short name collide: the second one's service is never published.
Wisp logs it and renames nothing.
