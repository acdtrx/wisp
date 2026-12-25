/**
 * The file modes Wisp sets on what is already there: owner-only for files and
 * directories that hold secrets (container.json, backup archives) left at the
 * umask default, and group-writable for a VM's disk images.
 */
import { constants } from 'node:fs';
import { chmod, open, stat } from 'node:fs/promises';
import { basename, dirname } from 'node:path';

const GROUP_OTHER_BITS = 0o077;

/**
 * A VM disk image's mode. libvirt hands the image to QEMU's user and group while
 * the VM runs, and can leave it with them; the deploy user is in that group, so
 * group-writable keeps the image writable whichever of the two holds it.
 */
const DISK_IMAGE_MODE = 0o660;

/* chmod refusals that are a property of the filesystem or the owner, not a
 * fault: vfat and a read-only mount answer with these, as does an entry
 * another user owns. CIFS without Unix extensions accepts the call and keeps
 * its mount-wide mode, which the re-stat below reports. */
const MODE_UNSUPPORTED_ERRORS = new Set(['EPERM', 'EROFS', 'ENOTSUP', 'EOPNOTSUPP']);

/**
 * Make a VM's disk image group-writable. An image another user owns keeps its
 * mode, and so does one on a filesystem without modes: what Wisp then cannot
 * write, `resizeDisk` refuses by name.
 */
export async function makeDiskImageGroupWritable(filePath) {
  const st = await stat(filePath);
  if (st.uid !== process.getuid() || (st.mode & 0o7777) === DISK_IMAGE_MODE) return;
  try {
    await chmod(filePath, DISK_IMAGE_MODE);
  } catch (err) {
    if (!MODE_UNSUPPORTED_ERRORS.has(err.code)) throw err;
  }
}

/**
 * Clear the group/other permission bits of a regular file or directory. The
 * path is opened without following a symlink and changed through the handle, so
 * a symlink planted in its place never redirects the chmod.
 *
 * @param {string} path
 * @param {{ type: 'file' | 'dir' }} opts - `type` the entry must be; anything else (symlink, FIFO, the other type) is left alone
 * @returns {Promise<null | { path: string, type: 'file' | 'dir', from: number, to: number, reason?: string }>}
 *   null when there is nothing to change (absent, wrong type, already owner-only);
 *   a `reason` when the change was attempted but not made (the filesystem keeps
 *   its own modes, or refused the chmod)
 */
export async function restrictToOwner(path, { type }) {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (err) {
    // ENOENT: nothing there. ELOOP: a symlink (O_NOFOLLOW) — never ours to change.
    if (err.code === 'ENOENT' || err.code === 'ELOOP') return null;
    throw err;
  }
  try {
    const st = await handle.stat();
    if (type === 'file' ? !st.isFile() : !st.isDirectory()) return null;
    const from = st.mode & 0o7777;
    if ((from & GROUP_OTHER_BITS) === 0) return null;
    const to = from & ~GROUP_OTHER_BITS;
    try {
      await handle.chmod(to);
    } catch (err) {
      if (!MODE_UNSUPPORTED_ERRORS.has(err.code)) throw err;
      return { path, type, from, to, reason: `chmod refused (${err.code})` };
    }
    const after = (await handle.stat()).mode & 0o7777;
    if ((after & GROUP_OTHER_BITS) !== 0) {
      return { path, type, from, to, reason: 'filesystem keeps its own modes' };
    }
    return { path, type, from, to: after };
  } finally {
    await handle.close().catch(() => { /* read-only handle; nothing left to flush */ });
  }
}

function formatMode(mode) {
  return `0${mode.toString(8).padStart(3, '0')}`;
}

/**
 * One line per directory for a list of `restrictToOwner` records: the
 * directory's own change first, then its files', e.g.
 * `/var/lib/wisp/containers/caddy: 0755 → 0700; container.json 0644 → 0600`.
 * A change attempted but not made carries its reason.
 *
 * @param {Array<{ path: string, type: 'file' | 'dir', from: number, to: number, reason?: string }>} changes
 * @returns {string[]}
 */
export function describeModeChanges(changes) {
  const byDir = new Map();
  for (const change of changes) {
    const dir = change.type === 'dir' ? change.path : dirname(change.path);
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir).push(change);
  }
  return [...byDir].map(([dir, list]) => {
    const parts = list.map((c) => {
      const label = c.type === 'dir' ? '' : `${basename(c.path)} `;
      const note = c.reason ? ` (not applied: ${c.reason})` : '';
      return `${label}${formatMode(c.from)} → ${formatMode(c.to)}${note}`;
    });
    return `${dir}: ${parts.join('; ')}`;
  });
}
