import { api } from './client.js';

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
