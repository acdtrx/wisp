/**
 * The shape of an env change (`{ KEY: { value?, secret? } | null }`: a PATCH's
 * `envPatch`, a deploy's env), checked before anything is written, its
 * messages about env variables, as either caller reads them: a key that trims to nothing, an entry
 * that is not an object or null, a value that is not a string, a secret flag
 * that is not a boolean. Pure: the macOS stub checks the same.
 */
import { containerError } from '../containerManagerShared.js';

export function validateEnvPatch(envPatch) {
  if (!envPatch || typeof envPatch !== 'object' || Array.isArray(envPatch)) {
    throw containerError('CONFIG_ERROR', 'The env change must be an object of env variables');
  }
  for (const [rawKey, entry] of Object.entries(envPatch)) {
    const key = rawKey.trim();
    if (!key) {
      throw containerError('CONFIG_ERROR', 'An env variable needs a name: an empty one, or one of spaces only, is refused');
    }
    if (entry === null) continue;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw containerError('CONFIG_ERROR', `Env variable "${key}": give it as { value, secret }, or null to remove it`);
    }
    if ('value' in entry && entry.value != null && typeof entry.value !== 'string') {
      throw containerError('CONFIG_ERROR', `Env variable "${key}": its value must be a string`);
    }
    if ('secret' in entry && typeof entry.secret !== 'boolean') {
      throw containerError('CONFIG_ERROR', `Env variable "${key}": its secret flag must be true or false`);
    }
  }
}

/**
 * Apply an envPatch delta to config.env (structured shape: { KEY: { value, secret? } }).
 * Returns true if anything actually changed.
 *
 * Delta semantics:
 *   envPatch[key] === null            → delete key
 *   envPatch[key] = { value?, secret? } → upsert; fields omitted are preserved
 *
 * Special rules:
 *   - Marking a key secret → non-secret without providing a new value resets the
 *     value to "" (so stored secrets are never leaked through the flag toggle).
 *   - Adding a brand-new key with secret:true requires an explicit value.
 */
export function applyEnvPatch(config, envPatch) {
  validateEnvPatch(envPatch);
  if (!config.env || typeof config.env !== 'object') config.env = {};
  let mutated = false;

  for (const [rawKey, entry] of Object.entries(envPatch)) {
    const key = rawKey.trim();

    if (entry === null) {
      if (key in config.env) {
        delete config.env[key];
        mutated = true;
      }
      continue;
    }

    const prev = config.env[key];
    const prevExists = !!prev && typeof prev === 'object';
    const prevSecret = !!(prevExists && prev.secret);
    const prevValue = prevExists && typeof prev.value === 'string' ? prev.value : '';

    const nextSecret = 'secret' in entry ? !!entry.secret : prevSecret;

    let nextValue;
    if ('value' in entry && typeof entry.value === 'string') {
      nextValue = entry.value;
    } else if (prevSecret && !nextSecret) {
      // secret → non-secret without explicit value: clear per UX contract.
      nextValue = '';
    } else if (prevExists) {
      nextValue = prevValue;
    } else {
      nextValue = '';
    }

    if (!prevExists && nextSecret && !('value' in entry && typeof entry.value === 'string')) {
      throw containerError('CONFIG_ERROR', `Secret env var "${key}" requires a value`);
    }

    const nextEntry = nextSecret ? { value: nextValue, secret: true } : { value: nextValue };

    if (!prevExists
      || prevSecret !== nextSecret
      || prevValue !== nextValue) {
      config.env[key] = nextEntry;
      mutated = true;
    }
  }

  return mutated;
}
