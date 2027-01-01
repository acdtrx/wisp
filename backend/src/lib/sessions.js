/**
 * The browser sessions Wisp has, in `config/sessions.json` (docs/specs/AUTH.md,
 * Sessions): of each, the hash of its token, which is also the id its streams and
 * consoles are kept by, and its last use.
 *
 * The file names the password its sessions were started under, and they are
 * sessions only while that password is in force. So whatever writes
 * `wisp-password`, `wispctl password` included, ends them all, in a Wisp that is
 * running too, and no write of this file can bring one back.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { writeJsonAtomic } from './base/index.js';
import { CONFIG_PATH } from './config.js';
import { log } from './log.js';
import { currentPasswordId } from './password.js';
import { compileJsonValidator } from './schemaValidation.js';
import { hashToken } from './tokenHash.js';

// Beside the config file, as the password is.
const SESSIONS_PATH = join(dirname(CONFIG_PATH), 'sessions.json');

/** A session lapses this long after its last use. */
export const SESSION_MAX_AGE_SECONDS = 7 * 86400;
/** A use within this long of the recorded one is not recorded: most requests write nothing. */
const USE_RECORD_INTERVAL_MS = 3_600_000;
const TOKEN_RANDOM_BYTES = 32;

const SHA256_HEX = { type: 'string', pattern: '^[0-9a-f]{64}$' };
const fileProblem = compileJsonValidator({
  type: 'object',
  required: ['passwordId', 'sessions'],
  properties: {
    passwordId: SHA256_HEX,
    sessions: {
      type: 'array',
      items: {
        type: 'object',
        required: ['tokenHash', 'lastUsedAt'],
        properties: {
          tokenHash: SHA256_HEX,
          lastUsedAt: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$' },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
});

/** The file's content as `stored` holds it, or why it is not what Wisp writes. */
function parseSessions(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { problem: 'not JSON' }; // the parser's message would quote the file
  }
  const problem = fileProblem(data);
  if (problem) return { problem: `${problem.instancePath || 'the file'} ${problem.message}` };
  return {
    passwordId: data.passwordId,
    sessions: new Map(data.sessions.map(({ tokenHash, lastUsedAt }) => [tokenHash, { id: tokenHash, lastUse: Date.parse(lastUsedAt) }])),
  };
}

function readSessionsFile() {
  const none = { passwordId: null, sessions: new Map() };
  let text;
  try {
    text = readFileSync(SESSIONS_PATH, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') log().warn({ err, path: SESSIONS_PATH }, 'The sessions file cannot be read: everyone has to sign in again');
    return none;
  }
  const { problem, ...read } = parseSessions(text);
  if (!problem) return read;
  log().warn({ path: SESSIONS_PATH, problem }, 'The sessions file is not what Wisp writes: everyone has to sign in again');
  return none;
}

/**
 * `{ passwordId, sessions }`, the sessions as id → `{ id, lastUse }` (ms). Read
 * once: only this module writes the file.
 */
let stored = null;

/** Read the file. The start calls it, so that what is wrong with it is logged there. */
export function loadSessions() {
  stored ??= readSessionsFile();
}

/** The sessions started under the password `passwordId` names; those of another one are over. */
function sessionsUnder(passwordId) {
  loadSessions();
  if (stored.passwordId !== passwordId) stored = { passwordId, sessions: new Map() };
  return stored.sessions;
}

/** True as well for a last use that is no date (NaN), which the file's pattern lets through. */
const isLapsed = ({ lastUse }) => !(Date.now() - lastUse < SESSION_MAX_AGE_SECONDS * 1000);

let writeChain = Promise.resolve();

/** Write the sessions as they are when the write's turn comes, without the lapsed ones. */
function writeSessions() {
  const write = writeChain.then(() => {
    const { passwordId, sessions } = stored;
    for (const session of sessions.values()) if (isLapsed(session)) sessions.delete(session.id);
    return writeJsonAtomic(SESSIONS_PATH, {
      passwordId,
      sessions: [...sessions.values()].map(({ id, lastUse }) => ({ tokenHash: id, lastUsedAt: new Date(lastUse).toISOString() })),
    }, { mode: 0o600 });
  });
  writeChain = write.catch(() => { /* the rejection is the caller's (write), not the chain's */ });
  return write;
}

/**
 * Write a session or its use. A failure is logged and no more: the session holds
 * until Wisp restarts, and a full disk must not lock out the user who would free it.
 */
async function writeSessionsOrWarn() {
  try {
    await writeSessions();
  } catch (err) {
    log().warn({ err, path: SESSIONS_PATH }, 'The sessions could not be written: a restart of Wisp forgets what changed');
  }
}

/**
 * Start a session under the password `passwordId` names, the one that let the
 * user in: where that was changed meanwhile, the session is over already.
 * Resolves to its token, which is kept nowhere.
 */
export async function createSession(passwordId) {
  const token = randomBytes(TOKEN_RANDOM_BYTES).toString('base64url');
  const id = hashToken(token);
  sessionsUnder(passwordId).set(id, { id, lastUse: Date.now() });
  await writeSessionsOrWarn();
  return token;
}

/** The session `id` names, or null when it is signed out, lapsed, or ended by a change of the password. */
function activeSession(id) {
  const session = sessionsUnder(currentPasswordId()).get(id);
  return session && !isLapsed(session) ? session : null;
}

export function isSessionActive(id) {
  return activeSession(id) !== null;
}

/** The active session a token is of, for `recordSessionUse` and its `id`, or null. */
export function findSession(token) {
  return activeSession(hashToken(token));
}

/**
 * Record that a session `findSession` gave is used now, unless its last hour's
 * use is recorded; returns whether it did. The file follows: no request waits
 * for it. It marks that session and looks none up, so one that ended since is
 * not brought back.
 */
export function recordSessionUse(session) {
  if (Date.now() - session.lastUse < USE_RECORD_INTERVAL_MS) return false;
  session.lastUse = Date.now();
  writeSessionsOrWarn();
  return true;
}

/**
 * End a session that was active in this process. Its token is refused from this
 * call on, and across a restart once the promise resolves: it rejects when the
 * file could not be written.
 */
export function removeSession(id) {
  stored.sessions.delete(id);
  return writeSessions();
}
