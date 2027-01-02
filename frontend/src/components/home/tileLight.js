/**
 * What a Home tile shows of its workload (docs/specs/UI-HOST.md, What it shows): `lit`
 * while it runs, `broken` for a container whose record cannot be read, `asleep` else;
 * `elsewhere` with no workload of this host.
 */
const LIT_STATES = new Set(['running', 'blocked']);

export function tileLight({ workload }) {
  if (workload == null) return 'elsewhere';
  if (workload.state === 'broken') return 'broken';
  return LIT_STATES.has(workload.state) ? 'lit' : 'asleep';
}

/** How many of the tiles shown there are of each. */
export function countTiles(tiles) {
  const counts = { lit: 0, broken: 0, asleep: 0, elsewhere: 0 };
  for (const tile of tiles) if (!tile.hidden) counts[tileLight(tile)] += 1;
  return counts;
}
