/**
 * Server-Sent Events helpers for Fastify reply.
 */
import { createAppError, errorBody } from './appErrors.js';
import { isSessionActive } from './sessions.js';

/**
 * Each open stream, and the session it was opened with; null for an API token's.
 * @type { Map<import('node:http').ServerResponse, string | null> }
 */
const openStreams = new Map();

/** Keepalive comment cadence — keeps NAT/proxy entries warm and lets the client's
 *  read-watchdog detect dead TCP without waiting for the next real event. Event-driven
 *  streams can sit idle for hours between pushes (e.g. /api/events with no host activity). */
const SSE_KEEPALIVE_MS = 25_000;

/**
 * Run `teardown` once the SSE client is gone. The response 'close' event fires
 * exactly once, so a listener attached after the client already left — during an
 * `await` in the handler, or before the handler ran (async auth hook) — would never
 * run and the stream's timers/subscriptions would leak. In that case `teardown`
 * runs immediately. Every SSE handler registers its teardown through this.
 * @param {import('fastify').FastifyReply} reply
 * @param {() => void} teardown
 */
export function onSSEClose(reply, teardown) {
  const raw = reply.raw;
  if (raw.destroyed) {
    teardown();
    return;
  }
  raw.once('close', teardown);
}

/**
 * Hijack the reply and set SSE headers. Call before writing to reply.raw.
 * Also starts a periodic comment-line keepalive on the connection.
 * Throws AUTH_INVALID when the session ended since the auth hook passed
 * the request (during an `await` in the handler): its streams are closed already.
 */
export function setupSSE(reply) {
  const sessionId = reply.request.user?.sessionId ?? null;
  if (sessionId !== null && !isSessionActive(sessionId)) throw createAppError('AUTH_INVALID', 'Your session has ended: sign in again');
  reply.hijack();
  const raw = reply.raw;
  openStreams.set(raw, sessionId);
  // A write after the stream was ended (a keepalive) is an 'error' event, not a
  // throw, and uncaught it would end the process. It can come for as long as a
  // client that stopped reading keeps the ended response from closing.
  raw.on('error', () => { /* the stream is over: what was written has no reader */ });
  const keepalive = setInterval(() => {
    try {
      raw.write(': keepalive\n\n');
    } catch {
      /* socket already closed; close handler clears the interval */
    }
  }, SSE_KEEPALIVE_MS);
  onSSEClose(reply, () => {
    clearInterval(keepalive);
    openStreams.delete(raw);
  });
  raw.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
  });
  // writeHead only stores the headers; Node sends them with the first body write.
  // A stream with nothing to say yet (a job before its first event) would leave
  // the client waiting for the response — and unable to tell 200 from a hang —
  // until the first event or keepalive.
  raw.flushHeaders();
}

/**
 * A scoped stream's error frame: the one error body (`{ error, detail }`) as its
 * `data:` line (docs/specs/ERROR-HANDLING.md, The error body).
 * @param {import('node:http').ServerResponse} raw
 */
export function writeSSEError(raw, err) {
  raw.write(`data: ${JSON.stringify(errorBody(err))}\n\n`);
}

/*
 * A stream whose session is over is destroyed, not ended: an ended response
 * waits for its client to read what is buffered, and one that stopped reading
 * would keep its stream.
 */

/** Cut the streams a session opened. */
export function closeSessionSSE(sessionId) {
  for (const [res, openedBy] of openStreams) {
    if (openedBy === sessionId) res.destroy();
  }
}

/** Cut every open stream, an API token's too. */
export function closeAllSSE() {
  for (const res of openStreams.keys()) res.destroy();
}

/** End every open stream after what was written to it, so the process can exit on SIGTERM. */
export function endAllSSE() {
  for (const res of openStreams.keys()) res.end();
}
