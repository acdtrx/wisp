/**
 * Tracking for live WebSocket consoles so we can force-close them on events
 * that invalidate prior auth (a sign-out, a password change). Without this, a
 * console opened before would keep serving until the operator disconnected, even
 * though new connections would (correctly) be rejected.
 */
import { isSessionEnded } from './endedSessions.js';

/** Each live socket, and the session it was opened with (consoles take nothing else). */
const liveSockets = new Map();

const SIGNED_OUT = 'signed out';

/*
 * A console's sockets live as long as the user keeps it open,
 * so there is no total cap — but a peer that vanished without a close (laptop
 * lid, dropped VPN) would leave the socket, and the VNC TCP leg or container
 * exec session behind it, open for good. Each tracked socket is pinged every
 * 30 s; one that hasn't answered the previous ping is terminated, and its close
 * tears down what it carried.
 */
export const WS_PING_INTERVAL_MS = 30_000;

export function trackWebSocket(socket, request, { pingIntervalMs = WS_PING_INTERVAL_MS } = {}) {
  const { sessionId } = request.user;
  liveSockets.set(socket, sessionId);
  let alive = true;
  socket.on('pong', () => { alive = true; });
  const timer = setInterval(() => {
    if (!alive) {
      socket.terminate();
      return;
    }
    alive = false;
    try {
      socket.ping();
    } catch {
      /* socket tearing down */
    }
  }, pingIntervalMs);
  timer.unref?.();
  socket.on('close', () => {
    clearInterval(timer);
    liveSockets.delete(socket);
  });
  // Signed out between the auth hook and the upgrade.
  if (isSessionEnded(sessionId)) closeSocket(socket, SIGNED_OUT);
}

/** How long a peer has to answer the close before its socket is cut, and with it the shell or VNC connection behind it. */
const WS_CLOSE_GRACE_MS = 1000;

function closeSocket(socket, reason) {
  try {
    socket.close(1008, reason);
  } catch {
    /* socket may already be tearing down */
  }
  setTimeout(() => socket.terminate(), WS_CLOSE_GRACE_MS).unref();
}

/** Close the consoles a session opened. */
export function closeSessionWebSockets(sessionId) {
  for (const [socket, openedBy] of liveSockets) {
    if (openedBy === sessionId) closeSocket(socket, SIGNED_OUT);
  }
}

export function closeAllWebSockets(reason = 'auth invalidated') {
  for (const socket of liveSockets.keys()) closeSocket(socket, reason);
}
