/**
 * The one read of a record, a JSON object in a file of its own (a container's, a
 * runner's, a run's), and what one that is there and cannot be read is. Such a record
 * holds secrets in plaintext and the JSON parser's own text quotes what it read, so
 * nothing of the file, nor its path, is in the error.
 */
import { readFile } from 'node:fs/promises';
import { getSystemErrorMap } from 'node:util';

const RECORD_UNREADABLE = Symbol('record-unreadable');

/** `err`, marked as the reason a record that is there cannot be read. */
export function asRecordUnreadable(err) {
  Object.defineProperty(err, RECORD_UNREADABLE, { value: true });
  return err;
}

/**
 * The one test of a broken record: `err`, which a read of it threw, says that it is there
 * and cannot be read.
 */
export function isRecordUnreadable(err) {
  return err?.[RECORD_UNREADABLE] === true;
}

/** Why the record cannot be read, in one line, from the error its read threw. */
export function recordUnreadableReason(err) {
  return err.raw ? `${err.message}: ${err.raw}` : err.message;
}

/** Why a file could not be read, without its path: "permission denied (EACCES)". */
export function fileErrorReason({ errno, code }) {
  const words = getSystemErrorMap().get(errno)?.[1];
  return words ? `${words} (${code})` : code ?? 'unknown error';
}

/** Where the JSON breaks, when the parser says: "line 3 column 5". */
function jsonErrorPlace({ message }) {
  return /\((line \d+ column \d+)\)$/.exec(message)?.[1];
}

/**
 * Read the record at `path`: null when there is none; INTERNAL_ERROR when it cannot be
 * opened and PARSE_ERROR when it is not a JSON object, both marked (isRecordUnreadable).
 * Writes are atomic (writeJsonAtomic), so a half-written file is never read.
 * @param {string} path
 * @param {string} what - the record, for the messages: `record of runner "r"`
 * @param {(code: string, message: string, raw?: string) => Error} createError - the caller's error factory
 * @returns {Promise<object | null>}
 */
export async function readJsonRecord(path, what, createError) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw asRecordUnreadable(createError('INTERNAL_ERROR', `Cannot read the ${what}`, fileErrorReason(err)));
  }
  let record;
  try {
    record = JSON.parse(text);
  } catch (err) {
    throw asRecordUnreadable(createError('PARSE_ERROR', `The ${what} is not valid JSON`, jsonErrorPlace(err)));
  }
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw asRecordUnreadable(createError('PARSE_ERROR', `The ${what} is not a JSON object`));
  }
  return record;
}

/**
 * A log of the records that are broken, which are read often: each is told once while it
 * lasts. Returns `tell(broken, scope)`, which every read of all the records of a scope
 * calls with the broken ones it found (name → reason); `warn(name, reason, scope)` is
 * called for those not told yet, or for another reason.
 * @param {(name: string, reason: string, scope: string) => void} warn
 * @returns {(broken: Map<string, string>, scope?: string) => void}
 */
export function createBrokenRecordLog(warn) {
  const told = new Map();
  return (broken, scope = '') => {
    const before = told.get(scope);
    if (broken.size > 0) told.set(scope, broken);
    else told.delete(scope);
    for (const [name, reason] of broken) {
      if (before?.get(name) !== reason) warn(name, reason, scope);
    }
  };
}
