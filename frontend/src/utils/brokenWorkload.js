/**
 * A broken container or runner (docs/specs/CONTAINERS.md, Lists and state;
 * docs/specs/RUNNERS.md, The runner): one whose record Wisp cannot read. Its list item is
 * its name, the state and `error`, the reason.
 */
import { shortImage } from './formatters.js';

export const isBroken = (workload) => workload?.state === 'broken';

/**
 * The broken workload whose page is shown, or null for the workload's own page. One
 * that leaves the list stays on screen until the page knows it is gone; deleted from this
 * page (`leaving`), until the delete leads away.
 *
 * @param {{ item: object | null, last: object | null, status: string, leaving: boolean }} page —
 *   `item`: its row now; `last`: the broken row last shown; `status`: its config record's
 */
export function brokenShown({ item, last, status, leaving }) {
  if (item) return isBroken(item) ? item : null;
  return leaving || status !== 'gone' ? last : null;
}

/** The line under a container's or a runner's name in the left panel. */
export const workloadLine = (workload) => (isBroken(workload) ? 'Record unreadable' : shortImage(workload.image));

/** What of workload `name` the list says that its config record follows: gone, there, or broken. */
export function listedAs(list, name) {
  if (!Array.isArray(list)) return undefined;
  const item = list.find((w) => w.name === name);
  if (!item) return 'gone';
  return isBroken(item) ? 'broken' : 'there';
}
