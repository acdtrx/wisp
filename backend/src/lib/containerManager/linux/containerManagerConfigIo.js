/**
 * Centralized I/O for container.json. All mutations go through writeContainerConfig
 * so config-write notifications (and any future schema validation, atomic writes, etc.)
 * have one place to live.
 */
import { join } from 'node:path';

import { containerError, containerState } from './containerManagerConnection.js';
import { getContainerDir } from './containerPaths.js';
import { createEmitter, readJsonRecord, writeJsonAtomic } from '../../base/index.js';

const configWrite = createEmitter('[containerManager] config-write', () => containerState.logger);

/**
 * The one read of a `container.json`, at `path`: CONTAINER_NOT_FOUND when it does not
 * exist, and readJsonRecord's errors when it cannot be read (isContainerRecordUnreadable):
 * the container's row in the list says them. `name` is the container it belongs to, for
 * the messages.
 */
export async function readContainerConfigFile(path, name) {
  const config = await readJsonRecord(path, `configuration of container "${name}"`, containerError);
  if (!config) throw containerError('CONTAINER_NOT_FOUND', `Container "${name}" not found`);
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
