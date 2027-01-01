/**
 * The runners as the API reads them (docs/specs/API-RUNNERS.md): the list,
 * a runner with its runs, and a run's record.
 */
import { getImageDigest } from '../containerManager/index.js';
import { createAppError } from '../appErrors.js';
import { log } from '../log.js';
import { runListItem, runnerForApi } from './runnerRecord.js';
import { listRunnerNames, listRuns, readRun, readRunner } from './runnerStore.js';
import { runLogSize } from './runLifecycle.js';

/** A run as the list's `lastRun` shows it. */
function lastRunOf(run) {
  return {
    name: run.name,
    label: run.label ?? null,
    state: run.state,
    outcome: run.outcome ?? null,
    exitCode: run.exitCode ?? null,
    startedAt: run.startedAt,
    endedAt: run.endedAt ?? null,
  };
}

/** `GET /api/runners`, the `runners` topic: each runner with how many runs are on, and its newest run. */
export async function listRunners() {
  const out = [];
  for (const name of await listRunnerNames()) {
    const [runner, runs] = await Promise.all([readRunner(name), listRuns(name)]);
    out.push({
      name,
      type: 'runner',
      image: runner.image,
      iconId: runner.iconId ?? null,
      runsOn: runs.filter((r) => r.state !== 'ended').length,
      lastRun: runs.length > 0 ? lastRunOf(runs[0]) : null,
    });
  }
  return out;
}

/**
 * `GET /api/runners/:name`: the runner, secrets masked, the digest the library
 * holds for its image now (null when it holds none, or containerd cannot be
 * asked), and every run it holds, newest first.
 */
export async function getRunnerDetail(name) {
  const runner = await readRunner(name);
  const runs = await listRuns(name);
  let imageDigest = null;
  try {
    imageDigest = await getImageDigest(runner.image);
  } catch (err) {
    log().warn({ err: err?.message || err, runner: name }, '[runners] reading the image digest failed');
  }
  return {
    ...runnerForApi(runner),
    imageDigest,
    runs: runs.map(runListItem),
  };
}

/** `GET /api/runners/:name/runs/:run`: the run's record, its runner's name, and its log's size. */
export async function getRunDetail(runnerName, runName) {
  await readRunner(runnerName);
  const run = await readRun(runnerName, runName);
  return { ...run, runner: runnerName, logSizeBytes: await runLogSize(runnerName, runName) };
}

/**
 * The runners as the overview shows them (docs/specs/API-HOST.md, Overview):
 * each one's image, and its runs that are on, newest first, with the
 * addresses they answer at.
 */
export async function listRunnersForOverview() {
  const out = [];
  for (const name of await listRunnerNames()) {
    const [runner, runs] = await Promise.all([readRunner(name), listRuns(name)]);
    out.push({
      name,
      image: runner.image,
      runsOn: runs.filter((r) => r.state !== 'ended').map((r) => ({
        name: r.name,
        label: r.label ?? null,
        state: r.state,
        startedAt: r.startedAt,
        ip: r.state === 'running' ? r.network?.ip ?? null : null,
        mdnsHostname: r.mdnsHostname ?? null,
      })),
    });
  }
  return out;
}

/**
 * Which runners use an image, as one read of them: a function of an image name
 * exactly as containerd lists it, answering the names of the runners whose
 * image it is. A read that fails throws.
 */
export async function readRunnerImageUsers() {
  const refs = [];
  for (const name of await listRunnerNames()) refs.push({ name, image: (await readRunner(name)).image });
  return (imageName) => refs.filter((r) => r.image === imageName).map((r) => r.name);
}

/** The names of the runners whose runs join the bridge `bridgeName`. A read that fails throws. */
export async function listRunnersOnBridge(bridgeName) {
  const names = [];
  for (const name of await listRunnerNames()) {
    if ((await readRunner(name)).network?.interface === bridgeName) names.push(name);
  }
  return names;
}

/**
 * Refuse to delete an image a runner names, as one a container uses is
 * refused (CONTAINER_IMAGE_IN_USE): its next run would find none.
 */
export async function assertNoRunnerUsesImage(imageName) {
  const users = (await readRunnerImageUsers())(imageName);
  if (users.length > 0) {
    const list = users.join(', ');
    throw createAppError('CONTAINER_IMAGE_IN_USE', `Image is in use by runner(s): ${list}`, list);
  }
}
