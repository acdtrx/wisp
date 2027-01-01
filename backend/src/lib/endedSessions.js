/**
 * The sessions a sign-out ended, in `config/ended-sessions.json`
 * (docs/specs/AUTH.md, Sessions). A session is a signed cookie that the server
 * keeps no record of, so what is kept is the sign-out: a cookie of a session
 * named here is refused although its signature holds. An entry is forgotten once
 * every cookie of its session has expired.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { writeJsonAtomic } from './base/index.js';
import { CONFIG_PATH } from './config.js';
import { compileJsonValidator } from './schemaValidation.js';

// Beside the config file, as the password is: both decide whether a cookie holds.
const ENDED_SESSIONS_PATH = join(dirname(CONFIG_PATH), 'ended-sessions.json');

const fileProblem = compileJsonValidator({
  type: 'object',
  required: ['sessions'],
  properties: {
    sessions: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'expiresAt'],
        properties: {
          id: { type: 'string', minLength: 1 },
          expiresAt: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$' },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
});

/** Read as no session ended, a broken file would let every signed-out cookie back in. */
function fileInvalid(reason) {
  return new Error(`${ENDED_SESSIONS_PATH}: ${reason}. Remove the file to start without it, and change the password: `
    + 'until then the sessions signed out in the last 7 days work again');
}

function readEndedSessions() {
  let text;
  try {
    text = readFileSync(ENDED_SESSIONS_PATH, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return new Map();
    throw err;
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw fileInvalid(`not JSON (${err.message})`);
  }
  const problem = fileProblem(data);
  if (problem) throw fileInvalid(`${problem.instancePath || 'the file'} ${problem.message}`);
  return new Map(data.sessions.map(({ id, expiresAt }) => [id, expiresAt]));
}

/** Session id → when its last cookie expires. Read once: only this module writes the file. */
let ended = null;

function endedSessions() {
  ended ??= readEndedSessions();
  return ended;
}

/** The start's check of the file: one that is not what Wisp writes stops it. */
export function checkEndedSessions() {
  endedSessions();
}

export function isSessionEnded(sessionId) {
  return endedSessions().has(sessionId);
}

let writeChain = Promise.resolve();

/**
 * Record that `sessionId` ended; `expiresAt` (a Date) is when the last of its
 * cookies expires. The session is refused from this call on, and across a
 * restart once the promise resolves: it rejects when the file could not be written.
 */
export function recordEndedSession(sessionId, expiresAt) {
  const sessions = endedSessions();
  const now = new Date().toISOString();
  for (const [id, expiry] of sessions) if (expiry <= now) sessions.delete(id);
  sessions.set(sessionId, expiresAt.toISOString());

  const write = writeChain.then(() => writeJsonAtomic(ENDED_SESSIONS_PATH, {
    sessions: [...sessions].map(([id, expiry]) => ({ id, expiresAt: expiry })),
  }));
  writeChain = write.catch(() => { /* the rejection is the caller's (write), not the chain's */ });
  return write;
}
