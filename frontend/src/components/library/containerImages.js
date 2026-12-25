/**
 * The library's OCI images as its table shows them (docs/specs/UI-HOST.md, Image
 * Library): their names taken apart and their versions grouped, pure.
 */

/** An image whose registry host is `localhost` (any case, no port): this host's own, never pulled, so never checked for updates. */
export function isLocalImage(name) {
  const text = String(name);
  const slash = text.indexOf('/');
  return slash > 0 && text.slice(0, slash).replace(/\.$/, '').toLowerCase() === 'localhost';
}

export function shortDigest(digest) {
  if (!digest) return '—';
  const s = String(digest).replace(/^sha256:/, '');
  return s.length > 14 ? `${s.slice(0, 14)}…` : s;
}

/**
 * An image name's repository, and its tag and digest where it has them. The tag's colon
 * comes after the last slash: one before it is the registry's port.
 */
export function splitImageName(name) {
  const [named, digest = null] = name.split('@', 2);
  const colon = named.lastIndexOf(':');
  if (colon <= named.lastIndexOf('/')) return { repository: named, tag: null, digest };
  return { repository: named.slice(0, colon), tag: named.slice(colon + 1), digest };
}

/** What tells a version from the others of its repository: its tag, its digest, or both. */
export function versionLabel(name) {
  const { tag, digest } = splitImageName(name);
  if (!digest) return tag ?? 'No tag';
  return `${tag ?? ''}@${shortDigest(digest)}`;
}

/** The newest first; one without a time last, and those of one time by name, the highest first. */
function byNewest(a, b) {
  const at = a.updated ? Date.parse(a.updated) : -Infinity;
  const bt = b.updated ? Date.parse(b.updated) : -Infinity;
  if (at !== bt) return bt > at ? 1 : -1;
  return b.name.localeCompare(a.name, undefined, { numeric: true });
}

/**
 * The images grouped by repository: `{ repository, name, versions }`, the versions
 * newest first, sorted by `name`, which is what the group's row shows: the repository,
 * or the image's own name when it is the only one.
 */
export function groupImageVersions(images) {
  const byRepository = new Map();
  for (const image of images) {
    const { repository } = splitImageName(image.name);
    if (!byRepository.has(repository)) byRepository.set(repository, []);
    byRepository.get(repository).push(image);
  }
  return [...byRepository]
    .map(([repository, versions]) => ({
      repository,
      name: versions.length === 1 ? versions[0].name : repository,
      versions: versions.sort(byNewest),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
