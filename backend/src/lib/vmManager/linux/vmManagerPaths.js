/**
 * vmManager's own paths. The VM root comes in through
 * `vmManager.configure({ vmsPath })`, so vmManager imports none of Wisp's policy
 * (docs/ARCHITECTURE.md, Boundaries). Which paths a request may name is that
 * policy: the caller checks them with `lib/paths.js` before it hands them over.
 */
import { resolve, sep } from 'node:path';

import { vmError } from '../vmManagerShared.js';

/** Subdirectory under each backup root that holds VM backups
 * (`<root>/vms/<vmName>/<timestamp>/`), beside container backups under `containers/`. */
export const VMS_BACKUP_DIRNAME = 'vms';

let vmsPath = null;

export function setVmManagerPaths(cfg) {
  if (!cfg || typeof cfg.vmsPath !== 'string' || !cfg.vmsPath.startsWith('/')) {
    throw new Error('vmManager.configure: vmsPath must be an absolute path');
  }
  vmsPath = cfg.vmsPath;
}

function requireConfigured() {
  if (vmsPath === null) {
    throw new Error('vmManager not configured — call vmManager.configure() during boot');
  }
}

export function getVmsPath() {
  requireConfigured();
  return vmsPath;
}

/**
 * `root` joined with `segments` (a name, a timestamp, a file name), each one
 * path segment: an empty one, `.`, `..`, or one holding `/` or NUL is refused
 * (PATH_NOT_ALLOWED), and so is a result not below `root`. Every path this
 * manager builds from a name it was given goes through here, so a caller
 * that skips the route's schema (the scheduler, MCP) cannot leave the
 * directory a segment is joined into, nor land in a sibling's.
 */
export function pathUnder(root, ...segments) {
  for (const segment of segments) {
    if (typeof segment !== 'string' || segment === '' || segment === '.' || segment === '..'
      || segment.includes('/') || segment.includes('\0')) {
      throw vmError('PATH_NOT_ALLOWED', `${JSON.stringify(segment)} is not one path segment`);
    }
  }
  const base = resolve(root);
  const full = resolve(base, ...segments);
  if (!full.startsWith(base + sep)) {
    throw vmError('PATH_NOT_ALLOWED', `"${segments.join('/')}" would leave its directory`);
  }
  return full;
}

export function getVMBasePath(name) {
  requireConfigured();
  return pathUnder(vmsPath, name);
}
