import { api } from './client.js';
import { postMultipart } from './upload.js';

/*
 * The runner routes (docs/specs/API-RUNNERS.md). The list is the `runners` topic; a
 * runner and a run are records, read again on the `changes` topic's `runner` cue.
 */

const runnerPath = (name) => `/api/runners/${encodeURIComponent(name)}`;

export function getRunner(name, { signal } = {}) {
  return api(runnerPath(name), { signal });
}

/** A job (pulls the image when the library does not hold it): answers its ack. */
export function createRunner(body) {
  return api('/api/runners', { method: 'POST', body });
}

/** The settings given change; runs that are on keep what they started with. */
export async function updateRunner(name, changes) {
  await api(runnerPath(name), { method: 'PATCH', body: changes });
}

/** A job: the image pulled again, or `image` taken in its place. Answers its ack. */
export function updateRunnerImage(name, image) {
  return api(`${runnerPath(name)}/image-update`, { method: 'POST', body: image ? { image } : {} });
}

/** A job: the runs that are on are killed, then everything of the runner goes. */
export function deleteRunner(name) {
  return api(runnerPath(name), { method: 'DELETE' });
}

const runPath = (name, run) => `${runnerPath(name)}/runs/${encodeURIComponent(run)}`;

/**
 * Start a run (`POST …/runs`): JSON without an input, multipart with one, its text
 * parts before its files. `parts` is the input, each `{ name, file }`, `name` where the
 * file goes, sent in their order. `onProgress` gets how much of the input is sent
 * (0–100). Answers `{ name }`, the run's.
 */
export function startRun(name, { label, env, parts }, { onProgress } = {}) {
  if (!parts) return api(`${runnerPath(name)}/runs`, { method: 'POST', body: { label, env } });
  const body = [];
  if (label !== undefined) body.push(['label', label]);
  if (env !== undefined) body.push(['env', JSON.stringify(env)]);
  for (const part of parts) body.push([part.name, part.file]);
  return postMultipart(`${runnerPath(name)}/runs`, body, { onProgress });
}

export function getRun(name, run, { signal } = {}) {
  return api(runPath(name, run), { signal });
}

/** SIGTERM, then SIGKILL after the run's grace period: answers once the signal is sent. */
export async function stopRun(name, run) {
  await api(`${runPath(name, run)}/stop`, { method: 'POST' });
}

/** SIGKILL, now. */
export async function killRun(name, run) {
  await api(`${runPath(name, run)}/kill`, { method: 'POST' });
}

/** The run's live figures, a scoped stream that ends with the run. */
export const runStatsUrl = (name, run, intervalMs) => `${runPath(name, run)}/stats?intervalMs=${intervalMs}`;

/** A kept folder of an ended run, as a download named `<runner>-<run>-<folder>.tar.gz`. */
export const runFolderUrl = (name, run, folder) => `${runPath(name, run)}/output/${encodeURIComponent(folder)}`;

/** The run's log, a scoped stream that ends with the run. */
export const runLogsUrl = (name, run) => `${runPath(name, run)}/logs`;

/** The whole log, as a download named `<runner>-<run>.log`. */
export const runLogDownloadUrl = (name, run) => `${runPath(name, run)}/log`;
