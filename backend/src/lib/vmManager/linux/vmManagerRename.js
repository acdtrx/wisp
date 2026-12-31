/**
 * VM rename mechanics, for renameVM (vmManagerConfig): move the VM's directory
 * and rewrite the paths under it in the domain XML (disk sources, NVRAM, loader).
 * A path elsewhere, such as a library image's, stays. A backup taken before
 * keeps the old directory in its manifest, and restore rewrites from that.
 */
import { rename as fsRename } from 'node:fs/promises';
import { basename } from 'node:path';

import { wrapVmError } from '../vmManagerShared.js';

function startsWithDir(filePath, dir) {
  if (typeof filePath !== 'string') return false;
  return filePath === dir || filePath.startsWith(`${dir}/`);
}

function rewriteAbs(filePath, oldDir, newDir) {
  if (!startsWithDir(filePath, oldDir)) return filePath;
  if (filePath === oldDir) return newDir;
  return `${newDir}${filePath.slice(oldDir.length)}`;
}

/**
 * Mutates the parsed domain object in place. Returns count of paths rewritten.
 */
export function rewriteDomainPaths(dom, oldDir, newDir) {
  if (!dom) return 0;
  let n = 0;

  // Disks: <disk><source file=".."/></disk>
  const disks = dom.devices?.disk;
  const diskList = Array.isArray(disks) ? disks : (disks ? [disks] : []);
  for (const d of diskList) {
    const src = d?.source;
    if (src && typeof src === 'object' && typeof src['@_file'] === 'string') {
      const next = rewriteAbs(src['@_file'], oldDir, newDir);
      if (next !== src['@_file']) {
        src['@_file'] = next;
        n += 1;
      }
    }
  }

  // OS: <os><nvram>...</nvram><loader readonly='no'>...</loader></os>
  const os = dom.os;
  if (os) {
    if (typeof os.nvram === 'string') {
      const next = rewriteAbs(os.nvram, oldDir, newDir);
      if (next !== os.nvram) { os.nvram = next; n += 1; }
    } else if (os.nvram && typeof os.nvram === 'object' && typeof os.nvram['#text'] === 'string') {
      const next = rewriteAbs(os.nvram['#text'], oldDir, newDir);
      if (next !== os.nvram['#text']) { os.nvram['#text'] = next; n += 1; }
    }
    // Writable loader (UEFI VARS template path) — we don't usually write
    // here, but rewrite defensively if it points into the per-VM dir.
    if (os.loader && typeof os.loader === 'object' && typeof os.loader['#text'] === 'string') {
      const next = rewriteAbs(os.loader['#text'], oldDir, newDir);
      if (next !== os.loader['#text']) { os.loader['#text'] = next; n += 1; }
    }
  }

  return n;
}

/**
 * Move a per-VM directory atomically. Same-filesystem rename(2). Returns
 * `true` on success, `false` only when `oldDir` does not exist (caller decides
 * whether that's acceptable). Any other failure throws a structured vmError
 * so the caller can roll back the libvirt rename.
 */
export async function moveVmDirectory(oldDir, newDir) {
  try {
    await fsRename(oldDir, newDir);
  } catch (err) {
    if (err && err.code === 'ENOENT') return false;
    throw wrapVmError('CONFIG_ERROR', `Failed to move the directory of VM "${basename(oldDir)}" to "${basename(newDir)}"`, err);
  }
  return true;
}
