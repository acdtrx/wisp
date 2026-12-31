/**
 * Loads config/runtime.env into process.env when imported. index.js imports it
 * before every other project module: config.js reads WISP_CONFIG_PATH (and
 * containerManager its socket path) as it loads, and static imports are
 * evaluated before the importing module's own code runs.
 *
 * Strict but for the retired keys, which migrations remove
 * (docs/specs/UPDATES.md, Runner); the start checks the file again once they
 * have run. Every WISP_* value is checked here, so the config and the ledger
 * the migrations work on never come from a bad line.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkRuntimeEnv, loadRuntimeEnv, RETIRED_ENV_KEYS } from './loadRuntimeEnv.js';

/** What the load warned of, for main() to log once the start's logger exists. */
export const runtimeEnvWarnings = [];

try {
  runtimeEnvWarnings.push(...loadRuntimeEnv(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..'), { tolerateKeys: RETIRED_ENV_KEYS }));
  checkRuntimeEnv();
} catch (err) {
  // Before any logger exists: stderr, which the journal keeps.
  process.stderr.write(`Failed to start: ${err.message}\n`);
  process.exit(1);
}
