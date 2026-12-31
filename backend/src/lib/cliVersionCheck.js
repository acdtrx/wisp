/**
 * The `wisp` CLI's version check (docs/specs/CLI.md, Version check). A request
 * without the header is not checked, since other clients send none, nor is a
 * public route, where the CLI downloads its update.
 *
 * It runs after the auth hook: a refusal then means the token was taken, which
 * lets `wisp login` save a profile it can `wisp update` from.
 */
import { createAppError } from './appErrors.js';
import { routeAuthLevel } from './auth.js';
import { getCurrentVersion } from './wispUpdate.js';

const CLI_VERSION_HEADER = 'wisp-cli-version';

/** The `onRequest` hook; `version` is this Wisp's, read once (an update restarts the process). */
export function createCliVersionHook(version = getCurrentVersion()) {
  return async (request) => {
    if (request.is404) return;
    if (routeAuthLevel(request.routeOptions.config) === 'public') return;
    const sent = request.headers[CLI_VERSION_HEADER];
    if (sent === undefined || sent === version) return;
    throw createAppError(
      'CLI_VERSION_MISMATCH',
      `This wisp CLI is ${sent} and this Wisp is ${version}: run \`wisp update\` to get this Wisp's CLI.`,
    );
  };
}
