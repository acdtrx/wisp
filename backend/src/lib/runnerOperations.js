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
import {
  assertContainerdConnected, ensureImage, getImageDigest, isLocalImageRef, pullImage, resolveContainerImageRef, validateEnvPatch,
} from './containerManager/index.js';
import { getDefaultBridge } from './networking/index.js';
import { startJob, titleForRunnerCreate, titleForRunnerDelete, titleForRunnerImageUpdate } from './jobs/index.js';
import { log as processLog } from './log.js';
import { acquireRunnerSharedHold, runnerCommandsSettled } from './runnerOperationLock.js';
import { followRunnerDelete } from './workloadFollowUps.js';
import {
  announceRunner, assertRunnerExists, assertRunnerNameFree, assertTakingRunCommands, changedRunnerRecord, createRun, endRunsOf, killRun,
  makeInputStagingDir, makeRunnerDir, newRunnerRecord, normalizeEnv, normalizeFolders, readRun, readRunner, removeRunsPastRetention,
  removeRunnerDir, RunInput, stopRun, updateRunner, writeRunner,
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
      await assertRunnerNameFree(name);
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
 * The runner `before` names, as it is now: RUNNER_NOT_FOUND once it was deleted,
 * also when another was made under its name since. Only its record's `createdAt`
 * tells the two apart.
 */
async function sameRunnerNow(before) {
  const now = await readRunner(before.name);
  if (now.createdAt !== before.createdAt) {
    throw createAppError('RUNNER_NOT_FOUND', `The runner "${before.name}" this start was sent to was deleted: the one there now was made since`);
  }
  return now;
}

/**
 * Start a run of the runner `name`: answers the run's name once it is named and
 * its record written; what follows is in its record. Refused RUNNER_BUSY,
 * RUNNER_NOT_FOUND or SHUTTING_DOWN.
 *
 * With an input, `receive(takeFile)` reads the request and gives each file part
 * to `takeFile(name, stream)`, which checks it as it arrives
 * (docs/specs/RUNNERS.md, A run). The runner is held only to name the run,
 * once the input is in: an upload in progress never keeps a job off the
 * runner, and a start whose runner was taken by a job meanwhile answers as a
 * start then would. One whose runner was deleted has lost its input with it, and
 * answers RUNNER_NOT_FOUND, whatever runner has the name by then.
 * @param {{ name: string, label?: string, env?: Record<string, string>, receive?: (takeFile: (name: string, stream: import('node:stream').Readable) => Promise<void>) => Promise<{ label?: string, env?: Record<string, string> }> }} args
 * @returns {Promise<{ name: string }>}
 */
export async function startRunnerRun({ name, label, env, receive }) {
  let received = null;
  try {
    // What refuses the start before its input is read: no upload is taken in for nothing.
    assertTakingRunCommands();
    const sentTo = await readRunner(name);
    acquireRunnerSharedHold(name)();
    assertContainerdConnected();
    let start = { label, env };
    if (receive) {
      try {
        received = new RunInput(await makeInputStagingDir(name));
        start = await receive((partName, stream) => received.receive(partName, stream));
      } catch (err) {
        // A runner deleted while its input came in (its staged input with it): RUNNER_NOT_FOUND, not what that did to the upload.
        await sameRunnerNow(sentTo);
        throw err;
      }
    }
    const release = acquireRunnerSharedHold(name);
    try {
      assertTakingRunCommands();
      const runner = await sameRunnerNow(sentTo);
      assertContainerdConnected();
      const input = received?.checkedFor(runner.folders) ?? null;
      const run = await createRun(runner, { label: start.label, env: checkStartEnv(start.env), input });
      if (input) received = null; // the run's launch has it now
      removeRunsPastRetention(runner).catch((err) => {
        processLog().warn({ err: err?.message || err, runner: name }, '[runners] applying the runner\'s keepRuns failed');
      });
      return { name: run };
    } finally {
      release();
    }
  } finally {
    await received?.discard();
  }
}

/**
 * Stop a run (SIGTERM, then SIGKILL after the grace its record carries), or
 * with `kill` kill it now. Answers once the signal is sent; the end is in the
 * run's record. RUNNER_RUN_NOT_ON once the run has ended, SHUTTING_DOWN once
 * Wisp is stopping. A broken runner's runs are stopped as any other's.
 * @param {{ name: string, run: string, kill?: boolean }} args
 */
export async function stopRunnerRun({ name, run, kill = false }) {
  assertTakingRunCommands();
  const release = acquireRunnerSharedHold(name);
  try {
    await assertRunnerExists(name);
    await readRun(name, run);
    assertContainerdConnected();
    if (kill) await killRun(name, run);
    else await stopRun(name, run);
  } finally {
    release();
  }
}

/**
 * Delete a runner as a job (kind `runner-delete`): every run of it that is
 * on is killed and its end waited for, then its directory goes with every
 * record, log and kept folder, and its section assignment (RUNNERS.md, The
 * runner). It reads no record, so a broken runner goes as any other, and so do
 * its runs. `done`: `{ name }`.
 * @param {{ name: string, log: object }} args
 */
export function startRunnerDeleteJob({ name, log }) {
  return startJob({
    kind: JOB_KIND.RUNNER_DELETE,
    title: titleForRunnerDelete(name),
    subject: runnerSubject(name),
    check: async () => {
      await assertRunnerExists(name);
      assertContainerdConnected();
    },
    log,
    run: async (report) => {
      await runnerCommandsSettled(name);
      report({ step: 'ending-runs', detail: 'Killing the runs that are on' });
      await endRunsOf(name);
      report({ step: 'removing', detail: 'Removing its runs, logs and output' });
      try {
        await removeRunnerDir(name);
      } finally {
        announceRunner(name, { image: true }); // also when a part of it is gone
      }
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
