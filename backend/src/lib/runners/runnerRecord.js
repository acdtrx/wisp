/**
 * A runner's record, `runner.json` (docs/specs/RUNNERS.md, The runner): made
 * from a create's body, its folders' rules, and the record as the API shows
 * it, with secret env values masked.
 */
import { createAppError } from '../appErrors.js';
import { applyEnvPatch, validateEnvPatch } from '../containerManager/index.js';

export const DEFAULT_STOP_GRACE_SECONDS = 10;
export const DEFAULT_KEEP_RUNS = 20;

/**
 * The folders' rules beyond their form (which the schema checks): each name
 * and each `containerPath` once, a path absolute with no `.` or `..` segment,
 * and none inside another's; no name every JavaScript object has
 * (`constructor`, `toString`), which the multipart parser refuses as a part's
 * name, so that a start could never send that folder's archive.
 * Returns the folders as stored, each path without a trailing slash.
 * @param {{ name: string, containerPath: string, keep?: boolean }[]} folders
 */
export function normalizeFolders(folders = []) {
  const names = new Set();
  const paths = new Set();
  const normalized = folders.map((f) => {
    const segments = f.containerPath.split('/').filter((s) => s.length > 0);
    if (!f.containerPath.startsWith('/') || segments.length === 0 || segments.some((s) => s === '.' || s === '..')) {
      throw createAppError('CONFIG_ERROR', `Folder "${f.name}": its path must be an absolute path in the container, not "${f.containerPath}"`);
    }
    const containerPath = `/${segments.join('/')}`;
    if (f.name in Object.prototype) throw createAppError('CONFIG_ERROR', `Folder "${f.name}": this name cannot be used, give the folder another`);
    if (names.has(f.name)) throw createAppError('CONFIG_ERROR', `Two folders are named "${f.name}": give each folder its own name`);
    if (paths.has(containerPath)) throw createAppError('CONFIG_ERROR', `Two folders are at "${containerPath}": give each folder its own path`);
    names.add(f.name);
    paths.add(containerPath);
    return { name: f.name, containerPath, keep: f.keep === true };
  });
  for (const inner of normalized) {
    const outer = normalized.find((f) => inner.containerPath.startsWith(`${f.containerPath}/`));
    if (outer) {
      throw createAppError('CONFIG_ERROR', `Folder "${inner.name}" at "${inner.containerPath}" is inside folder "${outer.name}" at "${outer.containerPath}": give it a path outside it`);
    }
  }
  return normalized;
}

/**
 * A create's env (`{ KEY: { value, secret? } }`) as stored: each name
 * trimmed, a secret one with its value. Refused as CONFIG_ERROR as a
 * container's env change is.
 */
export function normalizeEnv(env = {}) {
  validateEnvPatch(env);
  const out = {};
  for (const [rawKey, entry] of Object.entries(env)) {
    const key = rawKey.trim();
    if (entry === null) throw createAppError('CONFIG_ERROR', `Env variable "${key}": give it as { value, secret }`);
    if (Object.hasOwn(out, key)) throw createAppError('CONFIG_ERROR', `Env variable "${key}" is given twice`);
    const value = typeof entry.value === 'string' ? entry.value : '';
    if (entry.secret === true && !value) {
      throw createAppError('CONFIG_ERROR', `Env variable "${key}": a secret needs its value`);
    }
    out[key] = entry.secret === true ? { value, secret: true } : { value };
  }
  return out;
}

/**
 * The record a create stores, from its checked body. `image` is the ref the
 * library holds it under; `bridge` the bridge chosen (the default one when
 * the body names none).
 */
export function newRunnerRecord(body, { image, bridge }) {
  const record = {
    name: body.name,
    image,
    command: body.command ?? null,
    env: normalizeEnv(body.env),
    cpuLimit: body.cpuLimit ?? null,
    memoryLimitMiB: body.memoryLimitMiB ?? null,
    network: { interface: bridge },
    folders: normalizeFolders(body.folders),
    stopGraceSeconds: body.stopGraceSeconds ?? DEFAULT_STOP_GRACE_SECONDS,
    keepRuns: body.keepRuns ?? DEFAULT_KEEP_RUNS,
    createdAt: new Date().toISOString(),
  };
  if (typeof body.iconId === 'string' && body.iconId.trim()) record.iconId = body.iconId.trim();
  return record;
}

/**
 * A PATCH's changes applied to a runner's record (PATCH /api/runners/:name;
 * docs/specs/API-RUNNERS.md, Runners): `folders` replaces the list, `envPatch`
 * works as a container's, `iconId` null or empty removes the icon. Answers the
 * new record; the one given is left as it was.
 * @param {object} record - runner.json
 * @param {object} changes - the PATCH's checked body
 */
export function changedRunnerRecord(record, changes) {
  const next = structuredClone(record);
  for (const key of ['command', 'cpuLimit', 'memoryLimitMiB', 'stopGraceSeconds', 'keepRuns']) {
    if (key in changes) next[key] = changes[key];
  }
  if ('network' in changes) next.network = { ...next.network, ...changes.network };
  if ('folders' in changes) next.folders = normalizeFolders(changes.folders);
  if ('envPatch' in changes) applyEnvPatch(next, changes.envPatch);
  if ('iconId' in changes) {
    const icon = typeof changes.iconId === 'string' ? changes.iconId.trim() : '';
    if (icon) next.iconId = icon;
    else delete next.iconId;
  }
  return next;
}

/** The env as the API shows it: a secret entry is `{ value: null, secret: true, isSet }`. */
export function maskEnv(env = {}) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    out[k] = v?.secret
      ? { value: null, secret: true, isSet: typeof v.value === 'string' && v.value.length > 0 }
      : { value: v?.value ?? '' };
  }
  return out;
}

/** The runner's record as the API shows it, secrets masked, every field present. */
export function runnerForApi(record) {
  return {
    name: record.name,
    image: record.image,
    command: record.command ?? null,
    env: maskEnv(record.env),
    cpuLimit: record.cpuLimit ?? null,
    memoryLimitMiB: record.memoryLimitMiB ?? null,
    network: { interface: record.network?.interface ?? null },
    folders: record.folders ?? [],
    stopGraceSeconds: record.stopGraceSeconds,
    keepRuns: record.keepRuns,
    iconId: record.iconId ?? null,
    createdAt: record.createdAt,
  };
}

/** The env a run's process gets: the runner's, then the start's over it. */
export function runEnv(runnerEnv = {}, startEnv = {}) {
  const out = {};
  for (const [k, v] of Object.entries(runnerEnv)) out[k] = v?.value ?? '';
  return { ...out, ...startEnv };
}

/**
 * A run as its runner's detail lists it (GET /api/runners/:name;
 * docs/specs/API-RUNNERS.md, Runners): what the Runs table shows.
 * @param {object} run - run.json
 */
export function runListItem(run) {
  return {
    name: run.name,
    label: run.label ?? null,
    state: run.state,
    outcome: run.outcome ?? null,
    exitCode: run.exitCode ?? null,
    startedAt: run.startedAt,
    endedAt: run.endedAt ?? null,
    stopRequestedAt: run.stopRequestedAt ?? null,
    ip: run.network?.ip ?? null,
  };
}
