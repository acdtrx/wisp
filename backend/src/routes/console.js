import { createConnection } from 'node:net';

import { getVNCPort } from '../lib/vmManager/index.js';
import { isAllowedWsOrigin } from '../lib/wsOrigin.js';
import { trackWebSocket } from '../lib/wsTracking.js';
import { vmParamsSchema } from './schemas.js';

export default async function consoleRoutes(fastify) {
  // VNC: TCP proxy to QEMU VNC port. Auth already handled by the global
  // onRequest hook (the session cookie) — by the time we run, request.user is
  // set. The Origin check below stops cross-origin pages from opening this WS
  // even with a stolen cookie (CORS does not apply to WebSocket).
  // An invalid name is refused by the schema, before the upgrade.
  fastify.get('/console/:name/vnc', {
    websocket: true,
    config: { auth: 'session', answers: 'websocket' },
    schema: { params: vmParamsSchema() },
    handler: async (socket, request) => {
      const { name } = request.params;
      const log = request.log.child({ scope: 'vnc-console', vmName: name });

      if (!isAllowedWsOrigin(request)) {
        log.warn(
          { reason: 'origin_not_allowed', origin: request.headers?.origin, host: request.headers?.host },
          'VNC WebSocket rejected',
        );
        socket.close(1008, 'origin not allowed');
        return;
      }

      trackWebSocket(socket, request);

      let port;
      try {
        port = await getVNCPort(name);
      } catch (err) {
        log.warn(
          {
            reason: 'get_vnc_port_failed',
            code: err.code ?? 'UNKNOWN',
            message: err.message,
            detail: err.raw,
          },
          'VNC could not resolve graphics port (libvirt/XML or VM state)',
        );
        socket.close(4000, 'vnc unavailable');
        return;
      }

      /* The WS 'close' event fires once; if the client left during the await above, a
       * listener attached now would never run and the TCP leg to QEMU would stay open. */
      if (socket.readyState !== socket.OPEN) {
        log.info({ port }, 'VNC WebSocket closed before the TCP leg opened');
        return;
      }

      log.info({ port }, 'VNC opening TCP to QEMU');

      const sock = createConnection(port, '127.0.0.1', () => {
        clearTimeout(connectTimer);
        log.info({ port }, 'VNC TCP connected to QEMU');
      });
      // QEMU is local: a connect still pending after 10 s means it hung.
      // Once connected the leg lives as long as the WebSocket, whose pings bound it.
      const connectTimer = setTimeout(() => {
        log.warn({ port }, 'VNC TCP connect to QEMU timed out');
        sock.destroy();
        if (socket.readyState === 1) socket.close(1011, 'TCP error');
      }, 10_000);

      sock.on('data', (data) => {
        if (socket.readyState === 1) socket.send(data);
      });
      sock.on('error', (err) => {
        log.warn(
          {
            reason: 'qemu_tcp_error',
            message: err.message,
            code: err.code,
            errno: err.errno,
            syscall: err.syscall,
          },
          'VNC TCP socket error (QEMU side)',
        );
        if (socket.readyState === 1) socket.close(1011, 'TCP error');
      });
      sock.on('close', (hadError) => {
        clearTimeout(connectTimer);
        log.info({ port, hadError }, 'VNC TCP to QEMU closed');
        if (socket.readyState === 1) socket.close();
      });

      socket.on('message', (data) => {
        if (socket.readyState === 1 && !sock.destroyed) sock.write(data);
      });
      socket.on('close', (code, reason) => {
        log.info(
          {
            port,
            wsCloseCode: code,
            wsCloseReason: typeof reason === 'string' ? reason : reason?.toString?.() ?? '',
          },
          'VNC WebSocket closed',
        );
        sock.destroy();
      });
      socket.on('error', (err) => {
        log.warn({ reason: 'websocket_error', message: err?.message }, 'VNC WebSocket error');
        sock.destroy();
      });
    },
  });
}
