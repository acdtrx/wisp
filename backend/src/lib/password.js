/**
 * The login password, in `config/wisp-password` as a scrypt hash
 * (docs/specs/AUTH.md, The password). The start reads the file, and from then on
 * the password in force is the one held here: what `wispctl password` writes
 * holds from the next start.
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
 * A password as it is held: its hash, and the `id` that names it. The id is
 * another one at every change, be it to the same password, since each has a salt
 * of its own.
 */
function heldPassword(salt, key) {
  return { salt, key, id: createHash('sha256').update(key).digest('hex') };
}

/**
 * The password the file holds, from `scrypt:<salt hex>:<key hex>`; null when the
 * file is missing or empty. Throws when it can't be read or is in another form.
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
      'wisp-password is in an unsupported format — set a new password with `wispctl password --force`',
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
  return heldPassword(salt, key);
}

/** The password in force; null when none is set. */
let held = null;

/** Read the file, for the start: throws when it exists but can't be used. */
export function loadPassword() {
  held = readPasswordFile();
}

/** The id of the password in force, or null when none is set. */
export function currentPasswordId() {
  return held?.id ?? null;
}

/** Whether `input` is the password in force. */
export function verifyPassword(input) {
  return held !== null && timingSafeEqual(scryptSync(input, held.salt, SCRYPT_KEYLEN), held.key);
}

let writeChain = Promise.resolve();

/**
 * Change the password: the file, then what is held, so a write that fails leaves
 * the one in force. One change at a time: two at once could leave the file with
 * one password and Wisp with the other. It is hashed as it was typed, as
 * `verifyPassword` hashes what a sign-in sends.
 */
export async function setPassword(newPassword) {
  const str = String(newPassword);
  if (!str) throw createAppError('PASSWORD_EMPTY', 'Password cannot be empty');
  const salt = randomBytes(SCRYPT_SALT_LEN);
  const key = scryptSync(str, salt, SCRYPT_KEYLEN);
  const write = writeChain.then(async () => {
    await writeFileAtomic(PASSWORD_FILE, `scrypt:${salt.toString('hex')}:${key.toString('hex')}\n`, { mode: 0o600 });
    held = heldPassword(salt, key);
  });
  writeChain = write.catch(() => { /* the rejection is the caller's (write), not the chain's */ });
  await write;
}
