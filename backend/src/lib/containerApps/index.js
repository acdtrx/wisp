/**
 * containerApps — Wisp's app recipe layer. Sits beside routes as a peer
 * consumer of containerManager: takes a high-level app spec (e.g. Jellyfin
 * with libraries + GPU toggle) and translates it into containerManager API
 * calls (createContainer, updateContainerConfig, putMountFileTextContent,
 * execCommandInContainer). containerManager has zero knowledge of apps.
 *
 * Storage: each app container's metadata lives at config.metadata.app
 * (string id) and config.metadata.appConfig (object). containerManager
 * persists `metadata` verbatim and never introspects it.
 */
import {
  createContainer,
  updateContainerConfig,
  setContainerPendingRestart,
  updateContainerMount,
  deleteRemovedMountData,
  deleteContainer,
  getContainerConfig,
  getTaskState,
  isTaskOn,
  getMountFileTextContent,
  putMountFileTextContent,
  getMountFileSize,
  execCommandInContainer,
} from '../containerManager/index.js';
import { createAppError } from '../appErrors.js';
import { log } from '../log.js';

import {
  APP_REGISTRY,
  getAppModule,
  getAppEntry,
  isKnownApp,
} from './appRegistry.js';

export { APP_REGISTRY, getAppModule, getAppEntry, isKnownApp };

const RELOAD_DETAIL_MAX = 1000;

/**
 * Extract the useful part of a failed reload's output.
 *
 * Reload tools narrate before they fail: `caddy reload` emits several JSON log lines
 * ("using config from file", "adapted config to JSON", a formatting warning) and only then
 * prints the error that actually matters. Taking the *first* N characters therefore shows
 * the noise and truncates the diagnosis. Prefer the lines that look like errors, and when
 * falling back to raw output keep the tail, where the failure lives.
 */
function reloadFailureDetail(result) {
  const raw = (result.stderr || result.stdout || '').trim();
  if (!raw) return `exit ${result.exitCode}`;

  // Structured loggers put level/severity in the line; a bare `Error: …` has none.
  const errorLines = raw
    .split('\n')
    .filter((line) => /^error\b|"level":"(error|fatal|panic)"|\berror\b:/i.test(line.trim()));
  const chosen = errorLines.length ? errorLines.join('\n') : raw;

  return chosen.length > RELOAD_DETAIL_MAX ? `…${chosen.slice(-RELOAD_DETAIL_MAX)}` : chosen;
}

/**
 * Stable signature of an env map by name + value. `secret` is presentation-only.
 *
 * A reload can never apply an env change: the OCI spec's process env is built from
 * `config.env` when the task starts (containerManagerSpec.js), so a running process keeps
 * the environment it was exec'd with, and new files that refer to a new variable would be
 * judged against the old environment. Callers treat an env diff as restart-worthy.
 */
function envSig(env) {
  return JSON.stringify(
    Object.entries(env || {})
      .map(([key, entry]) => [key, entry && typeof entry === 'object' ? entry.value : entry])
      .sort((a, b) => (a[0] < b[0] ? -1 : 1)),
  );
}

/**
 * Mask app secrets in a container config response. Routes call this before
 * sending container details out over the wire.
 */
export function maskAppSecrets(config) {
  const appType = config?.metadata?.app;
  if (!appType) return config;
  const appModule = getAppModule(appType);
  if (!appModule?.maskSecrets) return config;
  const masked = { ...config, metadata: { ...config.metadata } };
  masked.metadata.appConfig = appModule.maskSecrets(config.metadata.appConfig);
  return masked;
}

/**
 * Names of the file mounts the container's app module declares secret for its
 * current appConfig (`getSecretMountNames`). Derived at read time from the stored
 * appConfig, so app containers need no stored flag — and none created before the
 * flag existed needs a migration.
 */
export function appSecretMountNames(config) {
  const appModule = getAppModule(config?.metadata?.app);
  const names = appModule?.getSecretMountNames?.(config.metadata.appConfig);
  return new Set(Array.isArray(names) ? names : []);
}

/**
 * Host mode of an app-declared secret file: owner-only. The container still
 * reads it — its process runs as the deploy user that owns the file, or, with
 * runAsRoot, as root (CAP_DAC_OVERRIDE) through the mount's idmap.
 */
const SECRET_FILE_MODE = 0o600;

/** putMountFileTextContent options for one of an app's generated files. */
function mountFileWriteOptions(appSecrets, mountName) {
  return appSecrets.has(mountName) ? { mode: SECRET_FILE_MODE } : {};
}

/**
 * Whether a mount's content is write-only: a file mount stored with `secret: true`
 * (generic containers — the user's flag) or declared secret by the container's app
 * module. Same rule on every surface: the content route refuses it, payloads show
 * `secret: true` with set/size metadata only.
 */
function isMountContentSecret(mount, appSecrets) {
  return mount?.type === 'file' && (mount.secret === true || appSecrets.has(mount.name));
}

/**
 * Outbound mount list: secret file mounts carry `secret: true`, `isSet` (content
 * on disk is non-empty) and `sizeBytes` — never content (there is none in the
 * config; this just says what the content route will refuse).
 */
async function describeMounts(config) {
  if (!Array.isArray(config.mounts)) return config.mounts;
  const appSecrets = appSecretMountNames(config);
  return Promise.all(config.mounts.map(async (m) => {
    if (!isMountContentSecret(m, appSecrets)) return m;
    const sizeBytes = await getMountFileSize(config.name, m.name);
    return { ...m, secret: true, isSet: (sizeBytes ?? 0) > 0, sizeBytes };
  }));
}

/**
 * Full outbound masking for a container config: env secrets become
 * `{ value: null, secret: true, isSet }`, secret file mounts are marked
 * (`describeMounts`), and the app's appConfig is masked via the app module.
 * Every surface that returns container details (REST routes, MCP tools) must
 * pass the config through here.
 */
export async function maskContainerConfigSecrets(config) {
  if (!config) return config;
  const masked = { ...config, mounts: await describeMounts(config) };
  if (config.env && typeof config.env === 'object') {
    const env = {};
    for (const [k, v] of Object.entries(config.env)) {
      if (v?.secret) {
        env[k] = {
          value: null,
          secret: true,
          isSet: typeof v.value === 'string' && v.value.length > 0,
        };
      } else {
        env[k] = { value: v?.value ?? '' };
      }
    }
    masked.env = env;
  }
  return maskAppSecrets(masked);
}

/**
 * Refuse reading a secret mount's content (`isMountContentSecret`) — for every
 * caller, session or token, admin or read. The manager refuses a stored
 * `secret: true` itself; this adds the mounts an app module declares secret,
 * which the manager knows nothing about. Unknown mount names fall through so
 * the manager's own 404 still applies.
 */
export function assertMountContentReadable(config, mountName) {
  const mount = (Array.isArray(config?.mounts) ? config.mounts : []).find((m) => m?.name === mountName);
  if (!mount || !isMountContentSecret(mount, appSecretMountNames(config))) return;
  throw createAppError(
    'CONTAINER_MOUNT_SECRET',
    `Mount "${mountName}" is secret`,
    'Secret file content is write-only — it can be replaced or cleared, never read back',
  );
}

/**
 * Refuse direct writes to a mount of an app container — its content (PUT content,
 * file upload) and its row definition (row PATCH: a rename would move a declared
 * secret file out from under its declared name).
 *
 * An app container's mount list belongs to its app module: create and
 * `applyAppConfig` write `mounts` wholesale from `generateDerivedConfig`, and the
 * module regenerates every file mount's content from appConfig on each save, so a
 * raw write would desync disk from appConfig and be silently overwritten on the
 * next save. Mount ownership is decided by the module that owns the container
 * (`metadata.app` resolving to a registry module) — the same condition under which
 * the UI swaps the generic Mounts section for the app's config form. A
 * `metadata.app` with no registered module owns nothing. Reads are not refused
 * here: a non-secret app file (a Caddyfile) is readable; secret ones are refused
 * by `assertMountContentReadable`.
 *
 * The mount must exist in `config.mounts`; unknown names fall through so the
 * manager's own 404 still applies.
 */
export function assertMountNotAppManaged(config, mountName) {
  const appType = config?.metadata?.app;
  if (!getAppModule(appType)) return;
  const mounts = Array.isArray(config.mounts) ? config.mounts : [];
  if (!mounts.some((m) => m?.name === mountName)) return;
  throw createAppError(
    'APP_CONFIG_ONLY',
    `Mount "${mountName}" is managed by the ${appType} app`,
    'App-managed mount content is generated from appConfig — configure the app, or eject to a generic container first',
  );
}

/**
 * Refuse adding a mount to an app container (`APP_CONFIG_ONLY`): its mounts
 * are derived from appConfig, so the next app save would drop a hand-added one
 * and delete its Local data. A `metadata.app` with no registered module owns
 * nothing.
 */
export function assertMountListNotAppManaged(config) {
  const appType = config?.metadata?.app;
  if (!getAppModule(appType)) return;
  throw createAppError(
    'APP_CONFIG_ONLY',
    `Mounts of this container are managed by the ${appType} app`,
    'App mounts are derived from appConfig — configure the app, or eject to a generic container first',
  );
}

/**
 * Refuse setting the devices of an app container whose app derives them
 * (`derivesDevices`): its next app save would replace them. On any other app
 * container the devices are the user's.
 */
export function assertDevicesNotAppManaged(config) {
  const appType = config?.metadata?.app;
  if (!getAppModule(appType)?.derivesDevices) return;
  throw createAppError(
    'APP_CONFIG_ONLY',
    `Devices of this container are managed by the ${appType} app`,
    'App devices are derived from appConfig — configure the app, or eject to a generic container first',
  );
}

/**
 * What an app module's derived config and links are given beside its appConfig:
 * the host's certificate (`{ domain, chain, key }` or null) for a module that
 * serves HTTPS with it (`usesHostCertificate`), nothing for any other.
 */
function appContext(appModule, certificate) {
  return appModule.usesHostCertificate ? { certificate: certificate ?? null } : {};
}

/**
 * The URLs a container's app publishes (CUSTOM-APPS.md, getPublishedLinks), or
 * none; `certificate` as for `applyAppConfig`.
 */
export function appPublishedLinks(config, { certificate } = {}) {
  const appModule = getAppModule(config?.metadata?.app);
  if (!appModule?.getPublishedLinks) return [];
  return appModule.getPublishedLinks(config.metadata.appConfig, appContext(appModule, certificate)) || [];
}

/** Whether a container is an app container whose app serves HTTPS with the host's certificate. */
export function usesHostCertificate(config) {
  return getAppModule(config?.metadata?.app)?.usesHostCertificate === true;
}

/**
 * Create an app container. Computes the derived config from the app module,
 * builds an expanded spec with all the regular containerManager fields plus
 * `metadata.app`/`metadata.appConfig`, then writes derived file contents into
 * the file mounts via the standard `putMountFileTextContent` primitive.
 *
 * On any failure after the container is created, the container is deleted
 * (rollback) so partially-configured containers don't linger.
 *
 * `certificate` is the host's certificate, given to an app that uses it
 * (`appContext`).
 *
 * @returns {Promise<{ name: string }>} createContainer's result — the create
 *   job's completion payload.
 */
export async function createAppContainer(spec, onStep, { certificate } = {}) {
  if (!isKnownApp(spec.app)) {
    throw createAppError('UNKNOWN_APP_TYPE', `Unknown app type "${spec.app}"`);
  }
  const appEntry = getAppEntry(spec.app);
  const appModule = appEntry.module;

  const initialAppConfig = spec.appConfig
    ? appModule.validateAppConfig(spec.appConfig, null)
    : appModule.getDefaultAppConfig({ containerName: spec.name });
  const derived = await appModule.generateDerivedConfig(initialAppConfig, appContext(appModule, certificate));
  const finalAppConfig = derived.appConfig ?? initialAppConfig;

  const expandedSpec = {
    name: spec.name,
    image: spec.image,
    iconId: spec.iconId,
    env: derived.env || {},
    mounts: derived.mounts || [],
    devices: appModule.derivesDevices ? derived.devices : [],
    runAsRoot: appEntry.requiresRoot ? true : spec.runAsRoot,
    services: appEntry.defaultServices?.length
      ? appEntry.defaultServices.map((s) => ({
          port: s.port,
          type: s.type,
          txt: { ...(s.txt || {}) },
        }))
      : undefined,
    metadata: { app: spec.app, appConfig: finalAppConfig },
  };

  const result = await createContainer(expandedSpec, onStep);

  if (derived.mountContents && Object.keys(derived.mountContents).length) {
    const appSecrets = appSecretMountNames(expandedSpec);
    try {
      for (const [mountName, content] of Object.entries(derived.mountContents)) {
        await putMountFileTextContent(spec.name, mountName, content, mountFileWriteOptions(appSecrets, mountName));
      }
    } catch (err) {
      // Roll back partially-configured container so the user can retry cleanly.
      try {
        await deleteContainer(spec.name);
      } catch (rollbackErr) {
        log().warn({ err: rollbackErr, container: spec.name }, 'Could not remove a half-made app container after its setup failed');
      }
      throw err;
    }
  }
  return result;
}

/**
 * The envPatch that turns `current` into exactly `next`. An app container's
 * env is wholly derived from its appConfig, so applying a config replaces the
 * set — through the manager's envPatch delta, the only env write it accepts.
 */
function envReplacementPatch(current, next) {
  const patch = {};
  for (const key of Object.keys(current || {})) {
    if (!(key in (next || {}))) patch[key] = null;
  }
  for (const [key, entry] of Object.entries(next || {})) {
    patch[key] = {
      value: typeof entry?.value === 'string' ? entry.value : '',
      secret: entry?.secret === true,
    };
  }
  return patch;
}

/**
 * Apply a new app config to an existing app container. Validates, derives,
 * persists the new metadata + container fields (env/mounts/devices), writes
 * any updated mount file contents, and — if the container is running —
 * issues the app's reload command. A container that needs a restart is not
 * reloaded (CUSTOM-APPS.md, Live Reload): no reload command, a saved field the
 * task only reads at start changed (env, mount layout, devices: the manager's
 * rule), or the container already flagged restart required — the running task
 * lacks what the new files were written for. `pendingRestart` is then set (or
 * stays). It is also set when the app reports `requiresRestartForChange`, or
 * the reload exec fails. `certificate` is the host's, for an app that uses it.
 *
 * When the reload itself rejects the new state (`APP_RELOAD_FAILED`), the
 * persisted config and mount file contents are rolled back to the previous
 * state before the error propagates — the app kept serving its old config,
 * so leaving the rejected one on disk would make the next restart/reboot
 * boot the container into a config its own app already refused.
 *
 * Mount data follows the app's intent, never a name diff: mounts the module
 * reports as renamed (`getMountRenames`) keep their data under the new name,
 * and the data of Local mounts the new config drops is deleted only once the
 * new config stands — after the reload accepted it, or when it will apply on
 * the next start — so a rejected reload still finds the data it rolls back to.
 *
 * Returns `{ requiresRestart, reloaded? }`.
 */
export async function applyAppConfig(name, newAppConfig, { certificate } = {}) {
  const config = await getContainerConfig(name);
  const appType = config?.metadata?.app;
  if (!appType) {
    throw createAppError('CONFIG_ERROR', `Container "${name}" is not an app container`);
  }
  const appModule = getAppModule(appType);
  if (!appModule) {
    throw createAppError('UNKNOWN_APP_TYPE', `Unknown app type "${appType}"`);
  }

  const oldAppConfig = config.metadata.appConfig;
  /* The flag as it stands before this save, for a rejected reload to restore. */
  const prevPendingRestart = config.pendingRestart ?? null;
  const validated = appModule.validateAppConfig(newAppConfig, oldAppConfig);
  const derived = await appModule.generateDerivedConfig(validated, appContext(appModule, certificate));
  const finalAppConfig = derived.appConfig ?? validated;

  const oldMounts = Array.isArray(config.mounts) ? config.mounts : [];
  const nextMounts = Array.isArray(derived.mounts) ? derived.mounts : [];
  const envChanged = envSig(config.env) !== envSig(derived.env);
  const mountRenames = appModule.getMountRenames?.(newAppConfig, oldAppConfig) ?? {};
  const hasMountRenames = Object.keys(mountRenames).length > 0;

  const updateChanges = {
    envPatch: envReplacementPatch(config.env, derived.env),
    mounts: nextMounts,
    metadata: { ...config.metadata, appConfig: finalAppConfig },
  };
  if (hasMountRenames) updateChanges.mountRenames = mountRenames;
  if (appModule.derivesDevices) updateChanges.devices = derived.devices;

  const task = await getTaskState(name);
  const isRunning = isTaskOn(task);
  const reloadCmd = appModule.getReloadCommand?.();
  const alreadyFlagged = prevPendingRestart !== null;
  // Decided before the persist, with only what can be known then; the persist's own
  // verdict on the saved fields (`persistFlagged`, below) completes it.
  const mayReload = isRunning && !!reloadCmd && !envChanged && !alreadyFlagged;

  // Snapshot every local file mount's backing content before persisting: the
  // writes below overwrite files named in mountContents. Only needed when a
  // reload may judge the new state — every other path keeps the persisted
  // config unconditionally. Directory mounts need no snapshot: persisting
  // never touches their contents (renames move whole directories and are
  // reversed by the rollback; dropped mounts keep their data until the new
  // config stands).
  let prevFileContents = null;
  if (mayReload) {
    prevFileContents = {};
    for (const m of oldMounts) {
      if (m.type !== 'file' || m.sourceId) continue;
      try {
        prevFileContents[m.name] = (await getMountFileTextContent(name, m.name)).content;
      } catch {
        /* no backing file on disk — nothing to restore for this mount */
      }
    }
  }

  const { removedMounts, requiresRestart: persistFlagged } = await updateContainerConfig(name, updateChanges);

  if (derived.mountContents && Object.keys(derived.mountContents).length) {
    const appSecrets = appSecretMountNames(updateChanges);
    for (const [mountName, content] of Object.entries(derived.mountContents)) {
      await putMountFileTextContent(name, mountName, content, mountFileWriteOptions(appSecrets, mountName));
    }
  }

  /** The new config stands: drop the data of Local mounts it no longer has. */
  const settle = async (result) => {
    for (const mountName of removedMounts) {
      await deleteRemovedMountData(name, mountName);
    }
    return result;
  };

  if (!isRunning) {
    return settle({ requiresRestart: false });
  }
  // A container that needs a restart is not reloaded: the running task lacks what the
  // new files were written for (a variable, a mount, a device), so the reload would fail
  // and roll the save back. The restart applies everything together. The persist has
  // flagged a running container whose mounts or devices changed; an env change and the
  // other cases are flagged here, and a flag already in force stays as it is.
  if (!mayReload || persistFlagged) {
    if (!alreadyFlagged && !persistFlagged) await setContainerPendingRestart(name, true);
    return settle({ requiresRestart: true });
  }

  const stillNeedsRestart = !!appModule.requiresRestartForChange?.(oldAppConfig, validated);

  try {
    const result = await execCommandInContainer(name, reloadCmd, { timeoutMs: 15000 });
    if (result.exitCode !== 0) {
      throw createAppError('APP_RELOAD_FAILED', `Reload failed (exit ${result.exitCode})`, reloadFailureDetail(result));
    }
    if (stillNeedsRestart) {
      await setContainerPendingRestart(name, true);
    }
  } catch (err) {
    if (err.code === 'APP_RELOAD_FAILED') {
      // The app rejected the new state and kept serving its previous config
      // (reload commands judge-then-apply). Restore the persisted config and
      // file contents to match: renamed mounts move back, and the backing
      // stores the persist created for rejected-state-only mounts are removed.
      try {
        const rollbackChanges = {
          envPatch: envReplacementPatch(derived.env, config.env),
          mounts: oldMounts,
          metadata: config.metadata,
        };
        if (hasMountRenames) {
          rollbackChanges.mountRenames = Object.fromEntries(
            Object.entries(mountRenames).map(([from, to]) => [to, from]),
          );
        }
        if (appModule.derivesDevices) {
          rollbackChanges.devices = Array.isArray(config.devices) ? config.devices : [];
        }
        const rolledBack = await updateContainerConfig(name, rollbackChanges);
        // Both writes compared mounts against a list that differs, so each may
        // have flagged a restart; the running app kept its old config.
        await setContainerPendingRestart(name, prevPendingRestart);
        for (const mountName of rolledBack.removedMounts) {
          await deleteRemovedMountData(name, mountName);
        }
        const prevSecrets = appSecretMountNames(config);
        for (const [mountName, content] of Object.entries(prevFileContents)) {
          await putMountFileTextContent(name, mountName, content, mountFileWriteOptions(prevSecrets, mountName));
        }
      } catch (rollbackErr) {
        err.raw = `${err.raw}\nRollback to the previous config also failed (${rollbackErr.message}); `
          + 'the persisted config may not match the running app — re-save a known-good config.';
      }
      throw err;
    }
    // Reload exec failed for non-app-related reason (e.g. command not found in
    // image). Surface as pendingRestart instead of bubbling the exec error.
    await setContainerPendingRestart(name, true);
    return settle({ requiresRestart: true });
  }
  return settle({ requiresRestart: stillNeedsRestart, reloaded: true });
}

/**
 * Eject an app container into a generic container. Clears `metadata.app`/
 * `metadata.appConfig` — env, mounts, devices, services, and any files
 * previously written by the app are preserved. The user can keep using the
 * container as a regular configurable container from this point on.
 *
 * The mounts the app declared secret get a stored `secret: true` first, so
 * their content stays write-only once the module no longer speaks for them.
 */
export async function eject(name) {
  const config = await getContainerConfig(name);
  if (!config?.metadata?.app) return;
  const appSecrets = appSecretMountNames(config);
  for (const m of Array.isArray(config.mounts) ? config.mounts : []) {
    if (m.type === 'file' && appSecrets.has(m.name) && m.secret !== true) {
      await updateContainerMount(name, m.name, { secret: true });
    }
  }
  const nextMeta = { ...config.metadata };
  delete nextMeta.app;
  delete nextMeta.appConfig;
  const metadata = Object.keys(nextMeta).length ? nextMeta : null;
  await updateContainerConfig(name, { metadata });
}
