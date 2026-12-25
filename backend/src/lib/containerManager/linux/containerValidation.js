/**
 * Container name validator (private to containerManager).
 *
 * Routes do their own validation against `lib/validation.js` before calling
 * the manager — this vendored copy is the manager's defense-in-depth at the
 * containerd boundary, kept here so containerManager has no Wisp-glue imports.
 */
import { containerError } from './containerManagerConnection.js';

const CONTAINER_NAME_MAX_LEN = 63;
/** containerd's rule for an id: letters and digits, with single `.`, `_` or `-` between them. */
const CONTAINER_NAME_REGEX = /^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$/;

export function validateContainerName(name) {
  if (name == null || typeof name !== 'string') {
    throw containerError('INVALID_CONTAINER_NAME', 'Container name is required');
  }
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    throw containerError('INVALID_CONTAINER_NAME', 'Container name cannot be empty');
  }
  if (trimmed !== name) {
    throw containerError('INVALID_CONTAINER_NAME', 'Container name cannot start or end with whitespace');
  }
  if (name.length > CONTAINER_NAME_MAX_LEN) {
    throw containerError(
      'INVALID_CONTAINER_NAME',
      `Container name must be at most ${CONTAINER_NAME_MAX_LEN} characters`,
    );
  }
  if (!CONTAINER_NAME_REGEX.test(name)) {
    throw containerError(
      'INVALID_CONTAINER_NAME',
      'Container name must be letters and digits, with single . _ or - between them',
    );
  }
}
