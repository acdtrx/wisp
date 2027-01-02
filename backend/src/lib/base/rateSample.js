/**
 * What the samplers of live figures (the host's, a VM's, a container's) share: a
 * rate is between two samples, and only while someone watches are they taken.
 */

/**
 * A sample older than this is from before a pause in watching: a rate since it would
 * be the average of the pause. Above the longest interval a stats stream can be asked
 * for (60 s: `intervalMs` in routes/containers.js and routes/runners.js).
 */
const PAUSE_MS = 90_000;

/** `previous` (taken at `previous.at`, in ms) when a rate at `now` can be since it, or null. */
export function sampleForRate(previous, now) {
  return previous && now - previous.at <= PAUSE_MS ? previous : null;
}
