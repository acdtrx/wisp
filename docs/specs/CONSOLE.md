# Consoles

The VM console (VNC) and the container console (a shell), both in the browser over a
WebSocket.

## The two sockets

- `/ws/console/:name/vnc` joins the browser's noVNC to QEMU's VNC port on `127.0.0.1`.
  QEMU picks the port, so it is read from the running VM's definition at each connect.
  Several consoles may be open on one VM. A VM whose console protocol is SPICE has no
  console in Wisp.
- `/ws/container-console/:name` starts a new `/bin/sh` on a PTY for every socket, in a
  running container, and kills it when the socket closes. `cols` and `rows` set its first
  size.
- Binary frames carry the data both ways. On the container's socket a text frame is
  control: `{ "type": "resize", "cols": n, "rows": n }`.
- When either side of the bridge closes or fails, the other closes too.

## Who may connect

- Consoles take the browser's session cookie and nothing else: an API token is refused,
  whatever its scope, so a leaked one opens no shell ([AUTH.md](AUTH.md)). No credential
  travels in the URL.
- The session, the name and the terminal's size are checked before the upgrade. A refusal
  there is an HTTP answer that the browser shows only as a close `1006`, and Wisp closes
  the connection after it.
- **The request's `Origin` must be Wisp's own host.** CORS does not cover WebSockets, and
  the cookie is sent from a sibling subdomain too. `WISP_ALLOWED_WS_ORIGINS`, a
  comma-separated list, adds origins for a frontend served from elsewhere.
- A password change closes every console, and a sign-out those of its session.

## Close codes

| Code | Socket | Meaning |
|---|---|---|
| `1000` `session ended` | container | The shell exited |
| `1005` | both | Closed with no code: the VM stopped, or Wisp did |
| `1006` | both | No close was received: a refused upgrade or a dropped network |
| `1008` | both | The origin is not allowed, the session was signed out, or the password was changed |
| `1011` | both | The connection to QEMU, or the shell's stream, failed |
| `4000` `vnc unavailable` | VM | No VNC port: a VM that has just started, SPICE, or no libvirt |
| `4000` `exec failed` | container | The container is not running, or its image has no `/bin/sh` |

## Reconnecting

- A console that closes on its own tries again with a growing delay, 12 times, and then
  shows that the connection was lost, with Retry.
- After a `1006` the client first reads an authenticated route: a lost session leads to
  the sign-in page, and anything else is retried.
- A page that is shown again, or a network that is back, connects at once.
- A console the user disconnected stays closed until they reconnect, or until its VM or
  container starts.
- **The VM console** retries only while the VM list shows the VM running, since a stop
  closes the console too. It connects by itself when the VM starts.
- **The container console** reads the code, because each connect is a new shell. After
  `session ended` or `exec failed` it waits for the user. Its count of tries starts over
  at the shell's first output: the socket opens before the shell is tried, so an open one
  proves nothing.
- A console has no time limit. The server pings each socket every 30 s and ends one that
  missed the last ping, with the shell or the VNC connection behind it.

## The screen

- A console is the page's Console tab, on a wide window. Its toolbar stands above the
  viewport and never covers it. Fullscreen shows the viewport alone.
- **Paste types the clipboard into the VM**, since QEMU's VNC has no clipboard bridge to
  the guest. It types as a US keyboard: a guest with another layout gets wrong characters,
  and what is not ASCII is skipped. In a container, paste is the terminal's own.
- The VM's display is scaled to the viewport.
- The well is dark in both themes. A theme change repaints the container's terminal
  without a reconnect.

## The vendored noVNC

- noVNC is upstream's source, fetched by `scripts/vendor-novnc.sh`, the one place that
  names its version. The reason it is not an npm dependency is in
  [TECH-STACK.md](../TECH-STACK.md#client).
- Every frontend build runs that script first, and the tree it makes is not committed. A
  host never builds: the release carries the built frontend.
- The bundler leaves `/vendor/` alone, and the console imports noVNC from there at
  runtime.
