/**
 * The value schemas the routes and the MCP tools both check input against
 * (lib/schemaValidation.js): one rule for a VM name, a container name, a
 * run id, a runner name and a run's name, wherever one arrives.
 */

/*
 * A VM's name is a path segment under its directory (docs/specs/VM-MANAGEMENT.md, Names):
 * letters, digits, dots, hyphens and underscores,
 * a leading letter or digit (so never `.` or `..`), no `..` anywhere, used
 * verbatim (never trimmed, so surrounding whitespace is refused).
 */
const WORKLOAD_NAME_PATTERN = '^(?!.*\\.\\.)[a-zA-Z0-9][a-zA-Z0-9._-]*$';

export const vmNameSchema = { type: 'string', maxLength: 128, pattern: WORKLOAD_NAME_PATTERN };

/**
 * A container's name is also its id in containerd, which takes letters and
 * digits with single `.`, `_` or `-` between them (its identifiers package):
 * none at an end, no two together (docs/specs/CONTAINERS.md, Name validation).
 */
const CONTAINER_NAME_PATTERN = '^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$';

export const containerNameSchema = { type: 'string', maxLength: 63, pattern: CONTAINER_NAME_PATTERN };

/**
 * The host bridge a container joins, or null: a network interface name as the
 * privileged helpers check it (backend/scripts/wisp-helper-lib.sh, IFACE_RE).
 */
export const containerBridgeSchema = { type: ['string', 'null'], pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,14}$' };

/** A container run's id, as the run log files are named (`YYYY-MM-DDTHH-mm-ss-SSSZ`). */
export const runIdSchema = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-\\d{3}Z$' };

/**
 * A runner's name: a container's rules, at most 40 characters, so that
 * `<runner>-<run>` fits a DNS label (docs/specs/RUNNERS.md, The runner).
 */
export const runnerNameSchema = { type: 'string', maxLength: 40, pattern: CONTAINER_NAME_PATTERN };

/** A run's name: two lowercase words joined by a hyphen (`brave-otter`). */
export const runNameSchema = { type: 'string', maxLength: 21, pattern: '^[a-z]+-[a-z]+$' };
