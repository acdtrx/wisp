/**
 * Centralized I/O for container.json. All mutations go through writeContainerConfig
 * so config-write notifications (and any future schema validation, atomic writes, etc.)
 * have one place to live.
 */
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { getSystemErrorMap } from 'node:util';

import { containerError, containerState } from './containerManagerConnection.js';
import { asRecordUnreadable } from '../containerManagerShared.js';
import { getContainerDir } from './containerPaths.js';
import { writeJsonAtomic } from '../../base/index.js';
import { createEmitter } from '../../base/index.js';

const configWrite = createEmitter('[containerManager] config-write', () => containerState.logger);

/** Why a file could not be read, without its path: "permission denied (EACCES)". */
function fileErrorReason({ errno, code }) {
  const words = getSystemErrorMap().get(errno)?.[1];
  return words ? `${words} (${code})` : code ?? 'unknown error';
}

/**
 * Where the JSON breaks, when the parser says: "line 3 column 5". Its own text can quote
 * the file, which holds secrets in plaintext, so nothing else of it is passed on.
 */
function jsonErrorPlace({ message }) {
  return /\((line \d+ column \d+)\)$/.exec(message)?.[1];
}

/**
 * The one read of a `container.json`, at `path`: CONTAINER_NOT_FOUND when it
 * does not exist, INTERNAL_ERROR when it cannot be read, PARSE_ERROR when it is
 * not a JSON object. The last two are marked (isContainerRecordUnreadable), and their
 * cause holds no path and nothing of the file: the container's row in the list says it.
 * `name` is the container it belongs to, for the messages.
 * Writes are atomic (writeJsonAtomic), so a half-written file is never read.
 */
export async function readContainerConfigFile(path, name) {
  let raw;
  try {
    raw = await readFile(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
      throw containerError('CONTAINER_NOT_FOUND', `Container "${name}" not found`);
    }
    throw asRecordUnreadable(containerError('INTERNAL_ERROR', `Cannot read the configuration of container "${name}"`, fileErrorReason(err)));
  }
  let config;
  try {
    config = JSON.parse(raw);
  } catch (err) {
    throw asRecordUnreadable(containerError('PARSE_ERROR', `The configuration of container "${name}" is not valid JSON`, jsonErrorPlace(err)));
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw asRecordUnreadable(containerError('PARSE_ERROR', `The configuration of container "${name}" is not a JSON object`));
  }
  return config;
}

/** A container's `container.json` (readContainerConfigFile's answers). */
export function readContainerConfig(name) {
  return readContainerConfigFile(join(getContainerDir(name), 'container.json'), name);
}

/* Secret env values (and app secrets such as API tokens) sit in plaintext in
 * container.json, so it is owner-only. Every write is a fresh file renamed
 * into place, so every write applies the mode. */
const CONTAINER_CONFIG_MODE = 0o600;

export async function writeContainerConfig(name, config) {
  const path = join(getContainerDir(name), 'container.json');
  await writeJsonAtomic(path, config, { mode: CONTAINER_CONFIG_MODE });
  notifyContainerConfigWrite(name);
}

export const subscribeContainerConfigWrite = configWrite.subscribe;

export function notifyContainerConfigWrite(name) {
  configWrite.emit(name);
}
