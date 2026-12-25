/**
 * Every command on a runner (app glue): one function per command, with its
 * lock, which the routes and the MCP tools call (docs/specs/API-RUNNERS.md).
 * A job (create, image update, delete) holds the runner alone through the job
 * starter (`subject`); an instant command (a start, a stop, a kill, an edit)
 * takes a shared hold for its call, so starts never wait for each other and
 * every one of them is refused RUNNER_BUSY while a job runs. No route takes
 * a lock itself.
 */
import { rm } from 'node:fs/promises';

import { createAppError } from './appErrors.js';
import {
  assertContainerdConnected, ensureImage, getImageDigest, isLocalImageRef, pullImage, resolveContainerImageRef, validateEnvPatch,
} from './containerManager/index.js';
import { getDefaultBridge } from './networking/index.js';
import { startJob, titleForRunnerCreate, titleForRunnerDelete, titleForRunnerImageUpdate } from './jobs/index.js';
import { log as processLog } from './log.js';
import { acquireRunnerSharedHold, runnerCommandsSettled } from './runnerOperationLock.js';
import { followRunnerDelete } from './workloadFollowUps.js';
import {
  announceRunner, assertTakingRunCommands, changedRunnerRecord, checkInput, createRun, endRunsOf, killRun,
  makeInputStagingDir, makeRunnerDir, newRunnerRecord, normalizeEnv, normalizeFolders, readRun, readRunner, removeRunsPastRetention,
  removeTree, runnerDir, runnerDirExists, stopRun, unpackInput, updateRunner, writeRunner,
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
      assertContainerdConnected();
      if (!body.image.trim()) throw createAppError('INVALID_CONTAINER_IMAGE_REF', 'Image reference is required');
      normalizeFolders(body.folders);
      normalizeEnv(body.env);
      if (await runnerDirExists(name)) throw createAppError('RUNNER_EXISTS', `A runner "${name}" exists`);
    },
    log,
    run: async (report) => {
      const image = await ensureImage(body.image.trim(), report);
      const bridge = body.network?.interface ?? await getDefaultBridge();
      if (!bridge) throw createAppError('CONFIG_ERROR', 'The host has no default bridge: name the runner\'s bridge');
      const record = newRunnerRecord(body, { image, bridge });
      await makeRunnerDir(name);
      await writeRunner(name, record);
      announceRunner(name, { image: true });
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
 * A start's checked parts, handed to the run: unpacked into its folders by
 * its launch, then their staging directory removed (`discard`, once, however
 * the launch ends).
 */
function stagedInput(stagingDir, parts) {
  let discarded = false;
  return {
    parts: parts.map(({ name, sizeBytes }) => ({ name, sizeBytes })),
    unpack: (folderDir) => unpackInput(parts, folderDir),
    discard: async () => {
      if (discarded) return;
      discarded = true;
      await rm(stagingDir, { recursive: true, force: true });
    },
  };
}

/** Whether two folder lists name the same folders: an input checked against one holds for the other. */
function sameFolderNames(a = [], b = []) {
  const names = (list) => list.map((f) => f.name).sort().join('\0');
  return names(a) === names(b);
}

/**
 * Start a run of the runner `name` (POST …/runs): answers the run's name once
 * it is named and its record written, `starting`; what follows is in its
 * record. Refused RUNNER_BUSY while a job holds the runner,
 * RUNNER_NOT_FOUND for a runner that is not there, SHUTTING_DOWN once Wisp
 * is stopping.
 *
 * A start with an input gives `receive(stagingDir)`, which reads the
 * request (its label, its env, then its file parts, staged in `stagingDir`)
 * and answers `{ label, env, parts }`: every part is checked against the
 * runner's folders before the run is named (RUNNER_INPUT_*), and a start
 * it refuses makes no run. The runner is held only from once the input is
 * in, to name the run: an upload in progress never keeps a job off the
 * runner, and a start whose runner was deleted, or taken by a job, while its
 * input came in answers as a start then would, its input removed.
 * @param {{ name: string, label?: string, env?: Record<string, string>, receive?: (stagingDir: string) => Promise<{ label?: string, env?: Record<string, string>, parts: { name: string, file: string, sizeBytes: number }[] }> }} args
 * @returns {Promise<{ name: string }>}
 */
export async function startRunnerRun({ name, label, env, receive }) {
  let stagingDir = null;
  try {
    // What refuses the start before its input is read: no upload is taken in for nothing.
    assertTakingRunCommands();
    const checkedAgainst = await readRunner(name);
    acquireRunnerSharedHold(name)();
    assertContainerdConnected();
    let start = { label, env, parts: [] };
    let parts = [];
    try {
      if (receive) {
        stagingDir = await makeInputStagingDir(name);
        start = await receive(stagingDir);
        parts = await checkInput(start.parts, checkedAgainst.folders);
      }
    } catch (err) {
      // A runner deleted while its input came in (its staged input with it): RUNNER_NOT_FOUND, not what that did to the upload.
      await readRunner(name);
      throw err;
    }
    const startEnv = checkStartEnv(start.env);
    const release = acquireRunnerSharedHold(name);
    try {
      assertTakingRunCommands();
      const runner = await readRunner(name);
      assertContainerdConnected();
      if (parts.length > 0 && !sameFolderNames(runner.folders, checkedAgainst.folders)) {
        parts = await checkInput(start.parts, runner.folders);
      }
      const input = parts.length > 0 ? stagedInput(stagingDir, parts) : null;
      const run = await createRun(runner, { label: start.label, env: startEnv, input });
      if (input) stagingDir = null; // the run's launch has it now
      removeRunsPastRetention(runner).catch((err) => {
        processLog().warn({ err: err?.message || err, runner: name }, '[runners] applying the runner\'s keepRuns failed');
      });
      return { name: run };
    } finally {
      release();
    }
  } finally {
    if (stagingDir) await rm(stagingDir, { recursive: true, force: true });
  }
}

/**
 * Stop a run (SIGTERM, then SIGKILL after the grace its record carries), or
 * with `kill` kill it now. Answers once the signal is sent; the end is in the
 * run's record. RUNNER_RUN_NOT_ON once the run has ended, SHUTTING_DOWN once
 * Wisp is stopping.
 * @param {{ name: string, run: string, kill?: boolean }} args
 */
export async function stopRunnerRun({ name, run, kill = false }) {
  assertTakingRunCommands();
  const release = acquireRunnerSharedHold(name);
  try {
    const runner = await readRunner(name);
    await readRun(name, run);
    assertContainerdConnected();
    if (kill) await killRun(runner, run);
    else await stopRun(runner, run);
  } finally {
    release();
  }
}

/**
 * Delete a runner as a job (kind `runner-delete`): every run of it that is
 * on is killed and its end waited for, then its directory goes with every
 * record, log and kept folder, and its section assignment (RUNNERS.md,
 * Deleting a runner). `done`:
 * `{ name }`.
 * @param {{ name: string, log: object }} args
 */
export function startRunnerDeleteJob({ name, log }) {
  return startJob({
    kind: JOB_KIND.RUNNER_DELETE,
    title: titleForRunnerDelete(name),
    subject: runnerSubject(name),
    check: async () => {
      await readRunner(name);
      assertContainerdConnected();
    },
    log,
    run: async (report) => {
      await runnerCommandsSettled(name);
      report({ step: 'ending-runs', detail: 'Killing the runs that are on' });
      await endRunsOf(name);
      report({ step: 'removing', detail: 'Removing its runs, logs and output' });
      await removeTree(runnerDir(name));
      announceRunner(name, { image: true });
      await followRunnerDelete({ name, log });
      return { name };
    },
  });
}

/**
 * Change a runner's settings (PATCH /api/runners/:name): those given, the
 * rest as they were. A run that is on keeps what it started with; the next
 * start takes the change. Refused RUNNER_BUSY while a job holds the runner.
 * @param {{ name: string, changes: object }} args - the PATCH's checked body
 */
export async function editRunner({ name, changes }) {
  const release = acquireRunnerSharedHold(name);
  try {
    await readRunner(name);
    await updateRunner(name, (record) => changedRunnerRecord(record, changes));
    announceRunner(name);
  } finally {
    release();
  }
}

/**
 * Pull the runner's image again, or move it to `image`, as a job (kind
 * `runner-image-update`): a `localhost/` ref is never pulled, only checked
 * present. Runs that are on keep the image they started from. `done`:
 * `{ name, image, imageDigest }`.
 * @param {{ name: string, image?: string, log: object }} args
 */
export function startRunnerImageUpdateJob({ name, image, log }) {
  let ref = null;
  return startJob({
    kind: JOB_KIND.RUNNER_IMAGE_UPDATE,
    title: titleForRunnerImageUpdate(name),
    subject: runnerSubject(name),
    check: async () => {
      const runner = await readRunner(name);
      assertContainerdConnected();
      if (typeof image === 'string' && !image.trim()) throw createAppError('INVALID_CONTAINER_IMAGE_REF', 'Image reference is required');
      // The ref a create stores: an exact local name when containerd has one, else the normalized ref.
      ({ ref } = await resolveContainerImageRef(image?.trim() || runner.image));
    },
    log,
    run: async (report) => {
      await runnerCommandsSettled(name);
      if (isLocalImageRef(ref)) {
        if (!(await getImageDigest(ref))) {
          throw createAppError('CONTAINER_IMAGE_NOT_FOUND', `No image ${ref} on this host: a localhost/ image is this host's own, and is never pulled`);
        }
      } else {
        report({ step: 'pulling', detail: ref });
        try {
          await pullImage(ref);
        } catch (err) {
          // An image imported under a registry's name has no registry to pull from: fine while it is here.
          if (!(await getImageDigest(ref))) {
            throw createAppError('IMAGE_PULL_FAILED', `Cannot pull "${ref}" and it is not present locally`, err.message);
          }
        }
      }
      await updateRunner(name, (record) => ({ ...record, image: ref }));
      announceRunner(name, { image: true });
      return { name, image: ref, imageDigest: await getImageDigest(ref) };
    },
  });
}
