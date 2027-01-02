/**
 * A broken container (docs/specs/CONTAINERS.md, Lists and state): one whose record Wisp
 * cannot read. Its list item is its name, the state and `error`, the reason.
 */
import { shortImage } from './formatters.js';

export const isBroken = (container) => container?.state === 'broken';

/**
 * The broken container whose page is shown, or null for the container's own page. One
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

/** The line under a container's name in the left panel. */
export const containerLine = (container) => (isBroken(container) ? 'Record unreadable' : shortImage(container.image));

/** What of container `name` the list says that its config record follows: gone, there, or broken. */
export function listedAs(list, name) {
  if (!Array.isArray(list)) return undefined;
  const item = list.find((c) => c.name === name);
  if (!item) return 'gone';
  return isBroken(item) ? 'broken' : 'there';
}
