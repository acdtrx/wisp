/**
 * Every command on a runner (app glue): one function per command, with its
 * lock, which the routes and the MCP tools call (docs/specs/API-RUNNERS.md).
 * A job (create, image update, delete) holds the runner alone through the job
 * starter (`subject`); an instant command (a start, a stop, a kill, an edit)
 * takes a shared hold for its call, so starts never wait for each other and
 * every one of them is refused RUNNER_BUSY while a job runs. No route takes
 * a lock itself.
 */
import { createAppError } from './appErrors.js';
import { ensureImage, validateEnvPatch } from './containerManager/index.js';
import { getDefaultContainerParentBridge } from './networking/index.js';
import { startJob, titleForRunnerCreate } from './jobs/index.js';
import { acquireRunnerSharedHold } from './runnerOperationLock.js';
import {
  announceRunner, createRun, makeRunnerDir, newRunnerRecord, normalizeEnv, normalizeFolders,
  readRunner, runnerDirExists, writeRunner,
} from './runners/index.js';
import { JOB_KIND } from '../../../shared/wireNames.js';

const runnerSubject = (name) => ({ type: 'runner', name });

/**
 * Create a runner as a job (kind `runner-create`), its image pulled when the
 * library does not hold it. A name taken, and folders or env that break
 * their rules, are answered at once. `done`: `{ name }`.
 * @param {{ body: object, log: object }} args - the create's checked body
 */
export function startRunnerCreateJob({ body, log }) {
  const { name } = body;
  return startJob({
    kind: JOB_KIND.RUNNER_CREATE,
    title: titleForRunnerCreate(name),
    subject: runnerSubject(name),
    check: async () => {
      if (!body.image.trim()) throw createAppError('INVALID_CONTAINER_IMAGE_REF', 'Image reference is required');
      normalizeFolders(body.folders);
      normalizeEnv(body.env);
      if (await runnerDirExists(name)) throw createAppError('RUNNER_EXISTS', `A runner "${name}" exists`);
    },
    log,
    run: async (report) => {
      const image = await ensureImage(body.image.trim(), report);
      const bridge = body.network?.interface ?? await getDefaultContainerParentBridge();
      if (!bridge) throw createAppError('CONFIG_ERROR', 'The host has no default bridge: name the runner\'s bridge');
      const record = newRunnerRecord(body, { image, bridge });
      await makeRunnerDir(name);
      await writeRunner(name, record);
      announceRunner(name);
      return { name };
    },
  });
}

/**
 * A start's env, `{ KEY: "value" }`, checked by the rules of a container's
 * env: each name trimmed and not empty, and given once.
 */
function checkStartEnv(env = {}) {
  validateEnvPatch(Object.fromEntries(Object.entries(env).map(([k, value]) => [k, { value }])));
  const out = {};
  for (const [rawKey, value] of Object.entries(env)) {
    const key = rawKey.trim();
    if (Object.hasOwn(out, key)) throw createAppError('CONFIG_ERROR', `Env variable "${key}" is given twice`);
    out[key] = value;
  }
  return out;
}

/**
 * Start a run of the runner `name` (POST …/runs): answers the run's name once
 * it is named and its record written, `starting`; what follows is in its
 * record. Refused RUNNER_BUSY while a job holds the runner,
 * RUNNER_NOT_FOUND for a runner that is not there.
 * @param {{ name: string, label?: string, env?: Record<string, string> }} args
 * @returns {Promise<{ name: string }>}
 */
export async function startRunnerRun({ name, label, env }) {
  const release = acquireRunnerSharedHold(name);
  try {
    const startEnv = checkStartEnv(env);
    const runner = await readRunner(name);
    const run = await createRun(runner, { label, env: startEnv, input: null });
    return { name: run };
  } finally {
    release();
  }
}
