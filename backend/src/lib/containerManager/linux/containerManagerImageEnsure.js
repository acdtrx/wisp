/**
 * The image a new workload is defined from, made present in the library:
 * the name containerd holds already, used as it is, or the normalized ref,
 * pulled (CONTAINERS-IMAGES.md → Image Management). A container's create and a
 * runner's create share it.
 */
import { containerError } from './containerManagerConnection.js';
import { resolveContainerImageRef } from './containerManagerImages.js';
import { pullImage, assertImagePullable } from './containerManagerPull.js';

/** How often a pull's progress says how long it has run: containerd's transfer has no percentage. */
const PULL_PROGRESS_MS = 15_000;

/**
 * Resolve `requested` and pull it unless containerd holds that name already.
 * The literal name containerd holds (an import's `localhost/…`, a picked
 * library name) is used verbatim — the only way a local-only ref works; a
 * `localhost/` ref is never pulled. Throws IMAGE_PULL_FAILED for a pull that
 * fails, CONTAINER_IMAGE_NOT_FOUND for a local ref that is not there.
 * @param {string} requested
 * @param {(event: object) => void} [onStep] - progress
 * @returns {Promise<string>} the ref to store
 */
export async function ensureImage(requested, onStep) {
  const { ref, local } = await resolveContainerImageRef(requested);
  if (local) {
    onStep?.({ step: 'using-local', detail: `Using local image ${ref}` });
    return ref;
  }
  assertImagePullable(ref);
  try {
    const pullStarted = Date.now();
    onStep?.({ step: 'pulling', detail: `Pulling ${ref}…` });
    const pullProgressTimer = setInterval(() => {
      const elapsedSec = Math.floor((Date.now() - pullStarted) / 1000);
      onStep?.({ step: 'pulling', detail: `Pulling ${ref}… (${elapsedSec}s elapsed)`, elapsedSec });
    }, PULL_PROGRESS_MS);
    try {
      await pullImage(ref, onStep);
    } finally {
      clearInterval(pullProgressTimer);
    }
  } catch (err) {
    throw containerError('IMAGE_PULL_FAILED', `Failed to pull image "${ref}"`, err.message);
  }
  return ref;
}
