/**
 * The image library's OCI images with what uses them (app glue): containerd's
 * images are containerManager's, a container's image too, and a runner's is
 * lib/runners/'s (docs/specs/API-CONTAINERS.md → GET /api/containers/images).
 */
import {
  listContainerImages, readContainerImageUsers, subscribeContainerListChange, subscribeImagesChange,
} from './containerManager/index.js';
import { readRunnerImageUsers, subscribeRunnerImageChange } from './runners/index.js';
import { log } from './log.js';

/**
 * What uses an image, by the lookups an image delete refuses by: a function of
 * the image's name, answering null for every image when the containers or the
 * runners cannot be read.
 */
async function readImageUsers() {
  try {
    const [containersOf, runnersOf] = await Promise.all([readContainerImageUsers(), readRunnerImageUsers()]);
    return (imageName) => [
      ...containersOf(imageName).map((name) => ({ kind: 'container', name })),
      ...runnersOf(imageName).map((name) => ({ kind: 'runner', name })),
    ];
  } catch (err) {
    log().warn({ err: err?.message || err }, '[images] cannot tell what uses the images');
    return () => null;
  }
}

/** The images, each with `usedBy`: the containers and runners that use it, or null when that cannot be told. */
export async function listImagesWithUsers() {
  const [images, usersOf] = await Promise.all([listContainerImages(), readImageUsers()]);
  return images.map((image) => ({ ...image, usedBy: usersOf(image.name) }));
}

/**
 * Subscribe to what changes `listImagesWithUsers`: `handler()` when an image is
 * added, replaced or removed, and when a container or a runner is created,
 * deleted or given another image. A cue to list again, which can come once
 * without a change: the first container list read after subscribing has none
 * before it to compare with. Returns an unsubscribe.
 */
export function subscribeImageListChange(handler) {
  let lastRefs;
  const unsubscribes = [
    subscribeImagesChange(() => handler()),
    subscribeRunnerImageChange(() => handler()),
    // The list changes with every state too: only its names and images matter here.
    subscribeContainerListChange((list) => {
      const refs = JSON.stringify(list?.map((c) => [c.name, c.image]) ?? null);
      if (refs === lastRefs) return;
      lastRefs = refs;
      handler();
    }),
  ];
  return () => { for (const unsubscribe of unsubscribes) unsubscribe(); };
}
