/*
 * A start's hold on its runner (lib/runnerOperations.js), with the runner
 * modules mocked (node --test --experimental-test-module-mocks): an upload
 * in progress never keeps a job off the runner, and a start whose runner was
 * deleted, or taken by a job, while its input came in answers as a start
 * then would, its staged input removed. A delete removes the runner's section
 * assignment.
 */
import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createAppError } from './appErrors.js';

const dir = mkdtempSync(path.join(tmpdir(), 'wisp-runner-ops-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));

let runnerGone = false;
const created = [];
let staged = 0;

const runner = { name: 'r', folders: [{ name: 'spec', containerPath: '/spec', keep: false }] };
const noop = () => {};
mock.module(new URL('./runners/index.js', import.meta.url).href, {
  exports: {
    readRunner: async (name) => {
      if (runnerGone) throw createAppError('RUNNER_NOT_FOUND', `No runner "${name}"`);
      return runner;
    },
    makeInputStagingDir: async () => {
      const made = path.join(dir, `.input-${(staged += 1)}`);
      mkdirSync(made);
      return made;
    },
    checkInput: async (parts) => {
      // The delete takes the staged input with the runner's directory.
      if (runnerGone) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${parts[0].file}'`), { code: 'ENOENT' });
      return parts.map((p) => ({ ...p, folder: p.name }));
    },
    createRun: async (_runner, start) => { created.push(start); return 'brave-otter'; },
    removeRunsPastRetention: async () => {},
    assertTakingRunCommands: noop,
    announceRunner: noop,
    changedRunnerRecord: (r) => r,
    endRunsOf: async () => {},
    unpackInput: async () => {},
    killRun: async () => {},
    makeRunnerDir: async () => {},
    newRunnerRecord: (b) => b,
    normalizeEnv: (e) => e,
    normalizeFolders: (f) => f,
    readRun: async () => ({}),
    removeTree: async () => {},
    runnerDir: () => dir,
    runnerDirExists: async () => false,
    stopRun: async () => {},
    updateRunner: async () => {},
    writeRunner: async () => {},
  },
});
mock.module(new URL('./containerManager/index.js', import.meta.url).href, {
  exports: {
    assertContainerdConnected: noop,
    ensureImage: async (r) => r,
    getImageDigest: async () => 'sha256:x',
    isLocalImageRef: () => false,
    pullImage: async () => {},
    resolveContainerImageRef: async (ref) => ({ ref }),
    validateEnvPatch: noop,
  },
});

/** The assignments the section store removed (lib/sections.js). */
const removedAssignments = [];
mock.module(new URL('./sections.js', import.meta.url).href, {
  exports: {
    removeWorkloadAssignment: async (type, name) => { removedAssignments.push(`${type}:${name}`); },
    renameWorkloadAssignment: async () => {},
  },
});

mock.module(new URL('./backupStatus.js', import.meta.url).href, {
  exports: { moveBackupStatus: async () => {}, forgetBackupStatus: async () => {} },
});
mock.module(new URL('./containerMdnsReconciler.js', import.meta.url).href, {
  exports: { publishContainer: async () => {}, unpublishContainer: async () => {} },
});

const { startRunnerDeleteJob, startRunnerRun } = await import('./runnerOperations.js');
const { whenJobEnds } = await import('./jobs/index.js');
const { acquireRunnerJobLock } = await import('./runnerOperationLock.js');

/** A start whose input comes in once `arrive()` is called; resolves to its answer or its error. */
function startWithSlowUpload() {
  let arrive;
  const arrived = new Promise((r) => { arrive = r; });
  let stagingDir = null;
  const answer = startRunnerRun({
    name: 'r',
    receive: async (d) => {
      stagingDir = d;
      const file = path.join(d, '0');
      writeFileSync(file, 'archive');
      await arrived;
      return { label: null, env: {}, parts: [{ name: 'spec', file, sizeBytes: 7 }] };
    },
  }).then((v) => v, (err) => err);
  return { arrive, answer, stagingDir: () => stagingDir };
}

const tick = () => new Promise((r) => setTimeout(r, 10));

test('a job takes the runner while an input comes in; the start then answers RUNNER_BUSY and its input is removed', async () => {
  const start = startWithSlowUpload();
  await tick();
  const releaseJob = acquireRunnerJobLock('r', 'delete'); // not refused by the upload
  start.arrive();
  const err = await start.answer;
  assert.equal(err.code, 'RUNNER_BUSY');
  assert.match(err.message, /delete/);
  assert.equal(existsSync(start.stagingDir()), false);
  assert.equal(created.length, 0);
  releaseJob();
});

test('a start whose runner was deleted while its input came in answers RUNNER_NOT_FOUND, its input removed', async () => {
  const start = startWithSlowUpload();
  await tick();
  runnerGone = true;
  start.arrive();
  const err = await start.answer;
  runnerGone = false;
  assert.equal(err.code, 'RUNNER_NOT_FOUND');
  assert.equal(existsSync(start.stagingDir()), false);
  assert.equal(created.length, 0);
});

test('a start while a job holds the runner is refused before its input is read', async () => {
  const releaseJob = acquireRunnerJobLock('r', 'image update');
  let read = false;
  const err = await startRunnerRun({ name: 'r', receive: async () => { read = true; return { parts: [] }; } }).catch((e) => e);
  releaseJob();
  assert.equal(err.code, 'RUNNER_BUSY');
  assert.equal(read, false);
});

test('a start with its input in names the run, which has its parts by name and size, and lets go of them once', async () => {
  const start = startWithSlowUpload();
  start.arrive();
  assert.deepEqual(await start.answer, { name: 'brave-otter' });
  const { input } = created.at(-1);
  assert.deepEqual(input.parts, [{ name: 'spec', sizeBytes: 7 }]);
  assert.equal(existsSync(start.stagingDir()), true, 'the launch has the staged parts');
  await input.discard();
  assert.equal(existsSync(start.stagingDir()), false);
});

test('a multipart start with no file part has no input, and leaves no staging directory', async () => {
  let stagingDir;
  await startRunnerRun({ name: 'r', receive: async (d) => { stagingDir = d; return { label: 'x', parts: [] }; } });
  assert.equal(created.at(-1).input, null);
  assert.equal(existsSync(stagingDir), false);
});

test('deleting a runner removes its section assignment, so a later runner of that name starts in Main', async () => {
  const quiet = { info: noop, warn: noop, error: noop, debug: noop, child: () => quiet };
  const { jobId } = await startRunnerDeleteJob({ name: 'r', log: quiet });
  await whenJobEnds(jobId);
  assert.deepEqual(removedAssignments, ['runner:r']);
});
