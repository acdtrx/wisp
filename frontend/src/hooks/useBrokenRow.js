import { useState } from 'react';

import { brokenShown, isBroken } from '../utils/brokenWorkload.js';

/**
 * The list row of workload `name` while its page is a broken workload's, or null for the
 * workload's own page (brokenShown).
 *
 * @param {string} name — the name the page shows
 * @param {{ item: object | null, status: string, leaving?: boolean }} page — its row now,
 *   its config record's status, and whether a delete confirmed on the page leads away from it
 */
export function useBrokenRow(name, { item, status, leaving = false }) {
  const [last, setLast] = useState(null);
  if (isBroken(item) && item !== last) setLast(item);
  return brokenShown({ item, last: last?.name === name ? last : null, status, leaving });
}
