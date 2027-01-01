import { createHash } from 'node:crypto';

/**
 * What Wisp stores of a token it gave out (an API token, a browser session's).
 * A plain SHA-256 is enough: a token is 32 random bytes, which nobody guesses
 * from its hash, where a password needs its slow one (lib/password.js).
 */
export function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}
