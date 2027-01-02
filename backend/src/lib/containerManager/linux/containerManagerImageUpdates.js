/**
 * OCI image update check, of every image or of one: pulls it again (containerd
 * skips the layers it has) and counts the containers of an image this check moved.
 * Nothing is stored on them: `updateAvailable` is worked out at each read, from
 * the library digests in the image-meta sidecar. Every check ends by refreshing
 * the sidecar and the container list cache, so every caller shows its result.
 */

import { containerError, containerState } from './containerManagerConnection.js';
import {
  listContainerImages, getImageDigest,
} from './containerManagerImages.js';
import { pullImage } from './containerManagerPull.js';
import { isImageOfContainer, isLocalImageRef } from './containerImageRef.js';
import { getTaskState } from './containerManagerLifecycle.js';
import { isTaskOn } from './containerTask.js';
import { readReadableContainers, refreshContainerListCache } from './containerManagerList.js';

export { getImageDigest };

/** The image update check runs on this platform (the hourly trigger arms only where it does). */
export const supportsImageUpdateChecks = true;

/** Cached summary — returned by GET /api/containers/images/update-status. */
let lastCheckedAt = null;
let lastImagesChecked = 0;
let lastImagesUpdated = 0;

export function getImageUpdateStatus() {
  return {
    lastCheckedAt,
    imagesChecked: lastImagesChecked,
    imagesUpdated: lastImagesUpdated,
  };
}

/**
 * Would this container show an update badge given a new library digest?
 * True when the container is running/paused AND its stored `imageDigest`
 * differs from the new digest. Read-only — nothing is persisted.
 */
async function containerFlaggedForDigest({ name, config }, newDigest) {
  if (!config.imageDigest || config.imageDigest === newDigest) return false;
  return isTaskOn(await getTaskState(name));
}

/**
 * How many containers now show an update badge for the images a check moved
 * (`updated`: image name → its new digest). They are read once, when every pull is
 * done; one whose record cannot be read is logged and not counted. A read that fails
 * skips that image's count, with its cause.
 * @param {Map<string, string>} updated
 * @param {(ev: object) => void} [onProgress]
 */
async function countFlaggedContainers(updated, onProgress) {
  if (updated.size === 0) return 0;
  let containers;
  try {
    containers = await readReadableContainers('image update check');
  } catch (err) {
    for (const ref of updated.keys()) onProgress?.({ step: 'skipped', ref, cause: err });
    return 0;
  }
  let flagged = 0;
  for (const [ref, digest] of updated) {
    try {
      for (const container of containers.filter(({ config }) => isImageOfContainer(ref, config.image))) {
        if (!(await containerFlaggedForDigest(container, digest))) continue;
        flagged += 1;
        onProgress?.({ step: 'flagged-container', name: container.name });
      }
    } catch (err) {
      onProgress?.({ step: 'skipped', ref, cause: err });
    }
  }
  return flagged;
}

const SKIPPED = Symbol('skipped');

/**
 * One digest read of a check. A failure skips the image (reported as `skipped`, with
 * the error as its `cause`), except an unreachable containerd, which ends the whole
 * check with its error.
 * @returns {Promise<string | null | typeof SKIPPED>}
 */
async function readDigestForCheck(ref, onProgress) {
  try {
    return await getImageDigest(ref);
  } catch (err) {
    if (err?.code === 'NO_CONTAINERD') throw err;
    onProgress?.({ step: 'skipped', ref, cause: err });
    return SKIPPED;
  }
}

/**
 * Pull a single ref: the digest it moved to, or null when it did not move or was skipped.
 * Internal; does not update cached summary, does not write to container.json.
 * @param {string} ref
 * @param {(ev: object) => void} [onProgress]
 * @param {{ index: number, total: number }} position
 * @returns {Promise<string | null>}
 */
async function checkOneImage(ref, onProgress, position) {
  onProgress?.({ step: 'checking', ref, index: position.index, total: position.total });

  if (isLocalImageRef(ref)) {
    // This host's own image: nothing upstream to compare with, and never pulled.
    onProgress?.({ step: 'skipped', ref, cause: containerError('CONTAINER_IMAGE_LOCAL', `${ref} is this host's own image: it is not pulled`) });
    return null;
  }

  const before = await readDigestForCheck(ref, onProgress);
  if (before === SKIPPED) return null;

  try {
    await pullImage(ref, () => {});
  } catch (err) {
    onProgress?.({ step: 'skipped', ref, cause: err });
    return null;
  }

  const after = await readDigestForCheck(ref, onProgress);
  if (after === SKIPPED) return null;
  if (!after || after === before) {
    onProgress?.({ step: 'unchanged', ref });
    return null;
  }

  onProgress?.({ step: 'updated', ref, oldDigest: before, newDigest: after });
  return after;
}

/**
 * Publish a finished check: re-read containerd's digests into the image-meta
 * sidecar, then rebuild the container list cache (which fires list-change → SSE)
 * from it. Awaited so callers that read `listContainers()` next see the result.
 */
async function publishCheckResult() {
  try {
    await listContainerImages();
  } catch (err) {
    /* containerd unreachable after the pulls — the sidecar keeps its previous digests */
    containerState.logger?.warn?.({ err: err?.message || String(err) }, 'Image-meta refresh after update check failed');
  }
  await refreshContainerListCache();
}

/**
 * Bulk check: iterate every image in the library, pull each, flag affected containers.
 * @param {(ev: object) => void} [onProgress]
 * @param {AbortSignal} [signal]
 * @returns {Promise<{ checked: number, updated: number, flaggedContainers: number, lastCheckedAt: string }>}
 */
export async function checkAllImagesForUpdates(onProgress, signal) {
  const images = await listContainerImages();
  const total = images.length;
  const updated = new Map();

  for (let i = 0; i < images.length; i += 1) {
    if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    const ref = images[i].name;
    const digest = await checkOneImage(ref, onProgress, { index: i + 1, total });
    if (digest) updated.set(ref, digest);
  }
  const flaggedContainers = await countFlaggedContainers(updated, onProgress);

  await publishCheckResult();

  lastCheckedAt = new Date().toISOString();
  lastImagesChecked = total;
  lastImagesUpdated = updated.size;

  return {
    checked: total,
    updated: updated.size,
    flaggedContainers,
    lastCheckedAt,
  };
}

/**
 * Single-image variant (per-row "Check this image" action).
 * @param {string} ref
 * @param {(ev: object) => void} [onProgress]
 * @param {AbortSignal} [signal]
 */
export async function checkSingleImageForUpdates(ref, onProgress, signal) {
  if (!ref || typeof ref !== 'string') {
    throw containerError('INVALID_CONTAINER_IMAGE_REF', 'Image reference is required');
  }
  if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });

  const digest = await checkOneImage(ref, onProgress, { index: 1, total: 1 });
  const updated = new Map(digest ? [[ref, digest]] : []);
  const flaggedContainers = await countFlaggedContainers(updated, onProgress);
  await publishCheckResult();

  lastCheckedAt = new Date().toISOString();

  return {
    checked: 1,
    updated: updated.size,
    flaggedContainers,
    lastCheckedAt,
  };
}
