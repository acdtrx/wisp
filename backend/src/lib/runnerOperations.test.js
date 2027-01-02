/*
 * A start and its hold on its runner (lib/runnerOperations.js), with the
 * runner modules mocked but for the input's (node --test
 * --experimental-test-module-mocks): an upload in progress never keeps a job
 * off the runner, and a start whose runner was deleted, or taken by a job,
 * while its input came in answers as a start then would, its staged input
 * removed; a runner made again under the same name does not take the start. Once the last byte is in, the start answers with nothing staged read
 * again, by the folders the runner has then. A delete removes the runner's
 * section assignment.
 */
import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import { createAppError } from './appErrors.js';
import { RunInput } from './runners/index.js';

const dir = mkdtempSync(path.join(tmpdir(), 'wisp-runner-ops-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));

let runnerGone = false;
const created = [];
let staged = 0;
/** Where the last start staged its input. */
let stagingDir = null;

const folder = (name) => ({ name, containerPath: `/${name}`, keep: false });
let runner = { name: 'r', folders: [folder('spec')], createdAt: '2026-12-01T10:00:00.000Z' };
const noop = () => {};
mock.module(new URL('./runners/index.js', import.meta.url).href, {
  exports: {
    readRunner: async (name) => {
      if (runnerGone) throw createAppError('RUNNER_NOT_FOUND', `No runner "${name}"`);
      return runner;
    },
    makeInputStagingDir: async () => {
      stagingDir = path.join(dir, `.input-${(staged += 1)}`);
      mkdirSync(stagingDir);
      return stagingDir;
    },
    RunInput,
    createRun: async (_runner, start) => { created.push(start); return 'brave-otter'; },
    removeRunsPastRetention: async () => {},
    assertTakingRunCommands: noop,
    announceRunner: noop,
    assertRunnerExists: async () => {},
    assertRunnerNameFree: async () => {},
    changedRunnerRecord: (r) => r,
    endRunsOf: async () => {},
    killRun: async () => {},
    makeRunnerDir: async () => {},
    newRunnerRecord: (b) => b,
    normalizeEnv: (e) => e,
    normalizeFolders: (f) => f,
    readRun: async () => ({}),
    removeTree: async () => {},
    runnerDir: () => dir,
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

/** An archive holding the file `a`. */
mkdirSync(path.join(dir, 'sent'));
writeFileSync(path.join(dir, 'sent', 'a'), 'hello');
const ARCHIVE = execFileSync('tar', ['-czf', '-', '-C', path.join(dir, 'sent'), 'a']);

/** A start whose input, the archive of `spec`, comes in once `arrive()` is called; resolves to its answer or its error. */
function startWithSlowUpload() {
  let arrive;
  const arrived = new Promise((r) => { arrive = r; });
  const answer = startRunnerRun({
    name: 'r',
    receive: async (takeFile) => {
      await arrived;
      await takeFile('spec', Readable.from([ARCHIVE]));
      return { label: null, env: {} };
    },
  }).then((v) => v, (err) => err);
  return { arrive, answer };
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
  assert.equal(existsSync(stagingDir), false);
  assert.equal(created.length, 0);
  releaseJob();
});

test('a start whose runner was deleted while its input came in answers RUNNER_NOT_FOUND, its input removed', async () => {
  const start = startWithSlowUpload();
  await tick();
  runnerGone = true;
  rmSync(stagingDir, { recursive: true }); // the delete takes the staged input with the runner's directory
  start.arrive();
  const err = await start.answer;
  runnerGone = false;
  assert.equal(err.code, 'RUNNER_NOT_FOUND');
  assert.equal(existsSync(stagingDir), false);
  assert.equal(created.length, 0);
});

/** The runner deleted, its staged input with it, and another made under its name. */
function replaceRunner() {
  rmSync(stagingDir, { recursive: true });
  runner = { ...runner, createdAt: '2026-12-01T10:05:00.000Z' };
}

test('a start whose runner was replaced by another of its name while its input came in answers RUNNER_NOT_FOUND, and makes no run', async (t) => {
  const before = runner;
  t.after(() => { runner = before; });
  const runs = created.length;
  const starts = {
    // The part's staging fails, its directory gone.
    'before its part came': async (takeFile) => {
      replaceRunner();
      await takeFile('spec', Readable.from([ARCHIVE]));
      return {};
    },
    'after its last part': async (takeFile) => {
      await takeFile('spec', Readable.from([ARCHIVE]));
      replaceRunner();
      return {};
    },
  };
  for (const [when, receive] of Object.entries(starts)) {
    runner = before;
    const err = await startRunnerRun({ name: 'r', receive }).catch((e) => e);
    assert.equal(err.code, 'RUNNER_NOT_FOUND', when);
    assert.match(err.message, /"r"/);
    assert.equal(existsSync(stagingDir), false, when);
  }
  assert.equal(created.length, runs);
});

test('a start while a job holds the runner is refused before its input is read', async () => {
  const releaseJob = acquireRunnerJobLock('r', 'image update');
  let read = false;
  const err = await startRunnerRun({ name: 'r', receive: async () => { read = true; return {}; } }).catch((e) => e);
  releaseJob();
  assert.equal(err.code, 'RUNNER_BUSY');
  assert.equal(read, false);
});

test('a start with its input in names the run, which has its parts by name and size, and lets go of them once', async () => {
  const start = startWithSlowUpload();
  start.arrive();
  assert.deepEqual(await start.answer, { name: 'brave-otter' });
  const { input } = created.at(-1);
  assert.deepEqual(input.parts, [{ name: 'spec', sizeBytes: ARCHIVE.length }]);
  assert.equal(existsSync(stagingDir), true, 'the launch has the staged parts');
  await input.discard();
  assert.equal(existsSync(stagingDir), false);
});

/**
 * A start whose staged parts are out of reach from the last byte in to its
 * answer: reading one then would fail. `meanwhile()` runs while they upload.
 */
async function startWithStagedOutOfReach(parts, meanwhile = noop) {
  const aside = path.join(dir, 'aside');
  try {
    return await startRunnerRun({
      name: 'r',
      receive: async (takeFile) => {
        for (const [name, bytes] of parts) await takeFile(name, Readable.from([bytes]));
        meanwhile();
        renameSync(stagingDir, aside);
        return {};
      },
    }).catch((err) => err);
  } finally {
    renameSync(aside, stagingDir);
  }
}

test('the start answers with nothing staged read again, and its run unpacks what was sent', async () => {
  assert.deepEqual(await startWithStagedOutOfReach([['spec', ARCHIVE], ['spec/b', Buffer.from('b')]]), { name: 'brave-otter' });
  const { input } = created.at(-1);
  const folders = path.join(dir, 'folders');
  mkdirSync(path.join(folders, 'spec'), { recursive: true });
  await input.unpack((name) => path.join(folders, name));
  assert.equal(readFileSync(path.join(folders, 'spec', 'a'), 'utf8'), 'hello');
  assert.equal(readFileSync(path.join(folders, 'spec', 'b'), 'utf8'), 'b');
  await input.discard();
  const refused = await startWithStagedOutOfReach([['spec', Buffer.from('no archive')]]);
  assert.equal(refused.code, 'RUNNER_INPUT_INVALID');
});

test('a runner whose folders are edited while the input comes in takes it by the folders it has then, nothing read again', async (t) => {
  const before = runner;
  t.after(() => { runner = before; });
  const edit = (...names) => () => { runner = { ...runner, folders: names.map(folder) }; };
  const runs = created.length;
  const gone = await startWithStagedOutOfReach([['spec', ARCHIVE]], edit('other'));
  assert.equal(gone.code, 'RUNNER_INPUT_FOLDER_UNKNOWN');
  assert.match(gone.message, /The part "spec"/);
  assert.equal(created.length, runs);
  assert.deepEqual(await startWithStagedOutOfReach([['spec', ARCHIVE]], edit('other', 'spec')), { name: 'brave-otter' });
  await created.at(-1).input.discard();
});

test('a multipart start with no file part has no input, and leaves no staging directory', async () => {
  await startRunnerRun({ name: 'r', receive: async () => ({ label: 'x' }) });
  assert.equal(created.at(-1).input, null);
  assert.equal(existsSync(stagingDir), false);
});

test('deleting a runner removes its section assignment, so a later runner of that name starts in Main', async () => {
  const quiet = { info: noop, warn: noop, error: noop, debug: noop, child: () => quiet };
  const { jobId } = await startRunnerDeleteJob({ name: 'r', log: quiet });
  await whenJobEnds(jobId);
  assert.deepEqual(removedAssignments, ['runner:r']);
});
