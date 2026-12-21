/**
 * What changed among the runners, for the events stream
 * (docs/specs/API.md): the list (`runners` topic) changes when a runner is
 * created, edited or deleted and when a run changes state; a runner's record
 * or one of its runs (`changes`, kind `runner`) on every write of either.
 */
import { createEmitter } from '../base/index.js';
import { log } from '../log.js';

const listChange = createEmitter('[runners] list-change', log);
const runnerChange = createEmitter('[runners] runner-change', log);

/** Handler: () — the list changed; a cue to read it again. Returns the unsubscribe. */
export const subscribeRunnersChange = listChange.subscribe;

/** Handler: (name) — the runner, or one of its runs, changed. Returns the unsubscribe. */
export const subscribeRunnerChange = runnerChange.subscribe;

/**
 * Tell both: the runner `name` changed, and with `list` (a create, an edit,
 * a delete, a run's state) the list too.
 */
export function announceRunner(name, { list = true } = {}) {
  runnerChange.emit(name);
  if (list) listChange.emit();
}
