/**
 * The login password, in `config/wisp-password` as a scrypt hash
 * (docs/specs/AUTH.md, The password). The file is read at each use rather than
 * cached, so what `wispctl password` writes applies without a restart.
 */
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { createAppError } from './appErrors.js';
import { writeFileAtomic } from './base/index.js';
import { CONFIG_PATH } from './config.js';

// Beside the config file, wherever WISP_CONFIG_PATH puts it, as the migration
// ledger is (docs/specs/CONFIGURATION.md → Password Storage).
const PASSWORD_FILE = join(dirname(CONFIG_PATH), 'wisp-password');
const SCRYPT_KEYLEN = 64;
const SCRYPT_SALT_LEN = 16;

/**
 * The stored hash, `{ salt, key }`, from `scrypt:<salt hex>:<key hex>`; null
 * when the file is missing or empty. Throws when it can't be read or is in
 * another form.
 */
function readPasswordFile() {
  if (!existsSync(PASSWORD_FILE)) return null;
  let raw;
  try {
    raw = readFileSync(PASSWORD_FILE, 'utf8').trim();
  } catch (err) {
    throw createAppError('PASSWORD_FILE_UNREADABLE', "wisp-password can't be read", err.message);
  }
  if (!raw) return null;
  if (!raw.startsWith('scrypt:')) {
    throw createAppError(
      'PASSWORD_FILE_UNSUPPORTED_FORMAT',
      'wisp-password is in an unsupported format — run `wispctl password` (or scripts/linux/setup/password.sh) to set a new password.',
    );
  }
  const parts = raw.slice(7).split(':');
  if (parts.length !== 2) {
    throw createAppError('PASSWORD_FILE_UNSUPPORTED_FORMAT', 'wisp-password file is malformed (expected scrypt:salt:hash)');
  }
  const salt = Buffer.from(parts[0], 'hex');
  const key = Buffer.from(parts[1], 'hex');
  if (salt.length !== SCRYPT_SALT_LEN || key.length !== SCRYPT_KEYLEN) {
    throw createAppError('PASSWORD_FILE_UNSUPPORTED_FORMAT', 'wisp-password file has the wrong scrypt parameters');
  }
  return { salt, key };
}

/** Startup check of wisp-password: throws when it exists but can't be used. */
export function checkPasswordFile() {
  readPasswordFile();
}

/**
 * Names a stored password: another one at every change, be it to the same
 * password, since each has a salt of its own. What is started under a password
 * (lib/sessions.js) takes the id from the read that proved it, never from a
 * later one: the file can be another by then.
 */
function passwordIdOf(key) {
  return createHash('sha256').update(key).digest('hex');
}

/** The id of the password in force. Throws when none is set. */
export function currentPasswordId() {
  const stored = readPasswordFile();
  if (!stored) throw createAppError('NO_PASSWORD_CONFIGURED', 'No password configured: run wispctl password (or scripts/linux/setup/password.sh)');
  return passwordIdOf(stored.key);
}

/** The id of the stored password when `input` is it, else null. */
export function verifyPassword(input) {
  const stored = readPasswordFile();
  if (!stored) return null;
  return timingSafeEqual(scryptSync(input, stored.salt, SCRYPT_KEYLEN), stored.key) ? passwordIdOf(stored.key) : null;
}

/**
 * Store a new password; resolves to its id. It is hashed as it was typed, as `verifyPassword`
 * hashes what a sign-in sends.
 */
export async function setPassword(newPassword) {
  const str = String(newPassword);
  if (!str) throw createAppError('PASSWORD_EMPTY', 'Password cannot be empty');
  const salt = randomBytes(SCRYPT_SALT_LEN);
  const key = scryptSync(str, salt, SCRYPT_KEYLEN);
  const line = `scrypt:${salt.toString('hex')}:${key.toString('hex')}\n`;
  await writeFileAtomic(PASSWORD_FILE, line, { mode: 0o600 });
  return passwordIdOf(key);
}
