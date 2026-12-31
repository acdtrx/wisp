/**
 * What changed among the runners, for the events stream (docs/specs/API.md,
 * Events stream (SSE)): the list (`runners` topic) changes when a runner is
 * created, edited or deleted and when a run changes state; a runner's record or
 * one of its runs (`changes`, kind `runner`) on every write of either; what the
 * runners' images are, when one is created, deleted or given another image.
 */
import { createEmitter } from '../base/index.js';
import { log } from '../log.js';

const listChange = createEmitter('[runners] list-change', log);
const runnerChange = createEmitter('[runners] runner-change', log);
const imageChange = createEmitter('[runners] image-change', log);

/** Handler: () — the list changed; a cue to read it again. Returns the unsubscribe. */
export const subscribeRunnersChange = listChange.subscribe;

/** Handler: (name) — the runner, or one of its runs, changed. Returns the unsubscribe. */
export const subscribeRunnerChange = runnerChange.subscribe;

/** Handler: () — a runner was created, deleted or given another image. Returns the unsubscribe. */
export const subscribeRunnerImageChange = imageChange.subscribe;

/**
 * Tell that the runner `name` changed; with `list` (a create, an edit, a
 * delete, a run's state) that the list did, and with `image` (a create, a
 * delete, an image update) that the images the runners use did.
 */
export function announceRunner(name, { list = true, image = false } = {}) {
  runnerChange.emit(name);
  if (list) listChange.emit();
  if (image) imageChange.emit();
}
