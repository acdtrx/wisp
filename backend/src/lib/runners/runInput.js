/**
 * A run's input (docs/specs/RUNNERS.md, A run → What a start takes): parts,
 * each a `.tar.gz` of the content of the runner's folder it is named for, or
 * one file for the path in a folder it is named for. Every part is checked,
 * in the order sent, before the run is named, and unpacked in that order as
 * its launch's first step. Nothing is written outside the run's folders: no
 * path, a part's or an entry's, may be absolute, leave its folder or pass
 * through a symbolic link the input makes, and an entry is a file, a folder
 * or a symbolic link. An entry named `._<name>`, or under a folder
 * so named, is left out before any check: macOS's `tar` adds one beside each
 * file with extended attributes.
 */
import { constants, createReadStream } from 'node:fs';
import { chmod, lstat, lutimes, mkdir, open, rename, symlink, unlink, utimes } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { createGunzip } from 'node:zlib';

import { createAppError, isAppError, wrapAppError } from '../appErrors.js';

import { readTar, TarFormatError } from './tarArchive.js';

/** The most file parts one start takes. */
export const INPUT_MAX_PARTS = 100;

const ALLOWED_KINDS = new Set(['file', 'directory', 'symlink']);
/** Bits a file unpacked keeps: setuid and setgid are dropped, as the file belongs to the run's user, not the archive's. */
const KEPT_MODE_BITS = 0o1777;
/** The mode of a file sent by itself. */
const SENT_FILE_MODE = 0o644;
/** The longest path, and path segment, an entry may have (Linux's PATH_MAX and NAME_MAX), in bytes. */
const PATH_MAX_BYTES = 4096;
const SEGMENT_MAX_BYTES = 255;
/** How much of an entry's path a refusal shows. */
const SHOWN_PATH_CHARS = 200;

/** A path as a message shows it: cut short past SHOWN_PATH_CHARS. */
function shown(value) {
  return value.length > SHOWN_PATH_CHARS ? `${value.slice(0, SHOWN_PATH_CHARS)}…` : value;
}

/** What a refusal names: the part, and the entry for one in an archive. */
const partText = (partName) => `The part "${shown(partName)}"`;
const entryText = (partName, entryPath) => `${partText(partName)}: its entry "${shown(entryPath)}"`;

const unsafe = (what, why) => createAppError('RUNNER_INPUT_UNSAFE', `${what} ${why}`);

/** Refuse a path, or a link's target, longer than Linux takes, or with a segment that is. */
function checkLength(what, value, valueText) {
  if (Buffer.byteLength(value) > PATH_MAX_BYTES) throw unsafe(what, `has a ${valueText} longer than ${PATH_MAX_BYTES} bytes`);
  if (value.split('/').some((seg) => Buffer.byteLength(seg) > SEGMENT_MAX_BYTES)) {
    throw unsafe(what, `has a ${valueText} with a name longer than ${SEGMENT_MAX_BYTES} bytes`);
  }
}

/**
 * A path in a folder, relative and normalized (`src/main.c`), or '' for the
 * folder itself (`./`). An absolute path and one that leaves the folder are
 * refused, `what` naming whose it is.
 */
export function pathInFolder(raw, what) {
  if (raw.startsWith('/')) throw unsafe(what, 'has an absolute path');
  const normalized = path.posix.normalize(raw.split('/').filter((s) => s !== '' && s !== '.').join('/'));
  if (normalized === '..' || normalized.startsWith('../')) throw unsafe(what, 'leaves its folder');
  return normalized === '.' ? '' : normalized;
}

/**
 * Where a part goes, from its name: `<folder>` for that folder's archive
 * (`rel` null), `<folder>/<path>` for one file, `rel` its path in the folder.
 * Refused RUNNER_INPUT_FOLDER_UNKNOWN for a name that starts with none of the
 * runner's folders, RUNNER_INPUT_UNSAFE for a path that is absolute, leaves
 * the folder or is too long, VALIDATION_FAILED for one that has an empty
 * segment or names no file.
 * @param {string} name
 * @param {Set<string>} folderNames
 * @returns {{ name: string, folder: string, rel: string | null }}
 */
export function partTarget(name, folderNames) {
  const what = partText(name);
  if (name.startsWith('/')) throw unsafe(what, 'has an absolute path');
  const slash = name.indexOf('/');
  const folder = slash === -1 ? name : name.slice(0, slash);
  if (!folderNames.has(folder)) {
    throw createAppError('RUNNER_INPUT_FOLDER_UNKNOWN', `${what} is named for none of the runner's folders`);
  }
  if (slash === -1) return { name, folder, rel: null };
  const raw = name.slice(slash + 1);
  if (raw.split('/').includes('')) {
    throw createAppError('VALIDATION_FAILED', `${what} has an empty segment: a file's part is named <folder>/<path>, a folder's archive <folder>`);
  }
  checkLength(what, raw, 'path');
  const rel = pathInFolder(raw, what);
  if (rel === '') throw createAppError('VALIDATION_FAILED', `${what} names its folder, not a file in it`);
  return { name, folder, rel };
}

/** The entry is, or is under, one named `._<name>`: macOS's AppleDouble file, never part of an input. */
function isAppleDouble(raw) {
  return raw.split('/').some((seg) => seg.startsWith('._'));
}

/**
 * The archive's tar events. The file's own errors (gone, unreadable) reach
 * the reader, and a reader that stops early closes the file.
 */
function readEvents(archivePath) {
  const gunzip = createGunzip();
  pipeline(createReadStream(archivePath), gunzip, () => {});
  return readTar(gunzip);
}

/**
 * What the parts checked so far make, by path under the run's folders: their
 * folders and links, never their files, so that a large input is checked in
 * little memory.
 */
class InputTree {
  dirs = new Set();
  links = new Set();

  /**
   * Take what `what` puts at `target` (`<folder>/<path>`): refused when a
   * folder on the way is a symbolic link, when a folder is put at a link's
   * path and when a link is put at a folder's. A file or a link put at a
   * link's path replaces it.
   */
  put(what, target, kind) {
    const segments = target.split('/');
    for (let i = 1; i < segments.length; i++) {
      const above = segments.slice(0, i).join('/');
      if (this.links.has(above)) throw unsafe(what, `is under "${shown(above)}", a symbolic link the input makes`);
      this.dirs.add(above);
    }
    if (kind === 'directory') {
      if (this.links.has(target)) throw unsafe(what, 'is a folder at the path of a symbolic link the input makes');
      this.dirs.add(target);
    } else if (kind === 'symlink') {
      if (this.dirs.has(target)) throw unsafe(what, 'is a symbolic link at the path of a folder the input makes');
      this.links.add(target);
    } else {
      this.links.delete(target);
    }
  }
}

/** Check one folder's archive, reading it whole, and take its entries into `tree`. */
async function checkArchive({ name, folder, file }, tree) {
  try {
    for await (const event of readEvents(file)) {
      if (event.type !== 'entry') continue;
      const { path: raw, kind, linkpath } = event.entry;
      if (isAppleDouble(raw)) continue;
      const what = entryText(name, raw);
      checkLength(what, raw, 'path');
      if (kind === 'symlink') checkLength(what, linkpath ?? '', 'link target');
      const rel = pathInFolder(raw, what);
      if (rel === '') continue;
      if (!ALLOWED_KINDS.has(kind)) throw unsafe(what, `is a ${kind}: only files, folders and symbolic links are taken`);
      tree.put(what, `${folder}/${rel}`, kind);
    }
  } catch (err) {
    if (err instanceof TarFormatError || (typeof err?.code === 'string' && err.code.startsWith('Z_'))) {
      throw createAppError('RUNNER_INPUT_INVALID', `${partText(name)} is not a .tar.gz that can be read`, err.message);
    }
    throw err;
  }
}

/**
 * Check a start's parts against the runner's folders, in the order sent,
 * reading each whole. Throws RUNNER_INPUT_INVALID, RUNNER_INPUT_UNSAFE or
 * RUNNER_INPUT_FOLDER_UNKNOWN, its message naming the part, and the entry.
 * Every part's name is checked before any archive is read.
 * @param {{ name: string, file: string, sizeBytes: number }[]} parts - `file`: where the part is staged
 * @param {{ name: string }[]} folders
 * @returns {Promise<{ name: string, folder: string, rel: string | null, file: string, sizeBytes: number }[]>}
 *   the parts as `unpackInput` takes them
 */
export async function checkInput(parts, folders) {
  const names = new Set(folders.map((f) => f.name));
  const checked = parts.map((part) => ({ ...part, ...partTarget(part.name, names) }));
  const tree = new InputTree();
  for (const part of checked) {
    if (part.rel === null) await checkArchive(part, tree);
    else tree.put(partText(part.name), `${part.folder}/${part.rel}`, 'file');
  }
  return checked;
}

/** Make `target`'s place: the folders on the way made, and a file or a link that is there removed, never followed. */
async function clearPlace(target) {
  await mkdir(path.dirname(target), { recursive: true, mode: 0o755 });
  const existing = await lstat(target).catch((err) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  if (existing?.isDirectory()) {
    throw createAppError('INTERNAL_ERROR', `"${path.basename(target)}" is a folder an earlier part or entry made, which a file or a link does not replace`);
  }
  if (existing) await unlink(target);
}

/**
 * Unpack a checked archive into its folder, `root`. The folders it names are
 * added to `dirs`, for their modes and times to be set once everything is
 * written.
 */
async function unpackArchive(archivePath, root, dirs) {
  let file = null;
  try {
    for await (const event of readEvents(archivePath)) {
      if (event.type === 'data') {
        if (file) await file.handle.write(event.chunk);
        continue;
      }
      if (event.type === 'end') {
        if (file) {
          await file.handle.close();
          await chmod(file.target, file.mode & KEPT_MODE_BITS);
          await utimes(file.target, file.mtime, file.mtime);
          file = null;
        }
        continue;
      }
      const { entry } = event;
      // Its data events find no file open, and are dropped.
      if (isAppleDouble(entry.path)) continue;
      const rel = pathInFolder(entry.path, `The entry "${shown(entry.path)}"`);
      if (rel === '') continue;
      const target = path.join(root, rel);
      if (entry.kind === 'directory') {
        await mkdir(target, { recursive: true, mode: 0o700 });
        dirs.push({ target, mode: entry.mode, mtime: entry.mtime, depth: rel.split('/').length });
      } else if (entry.kind === 'file') {
        await clearPlace(target);
        const handle = await open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
        file = { handle, target, mode: entry.mode, mtime: entry.mtime };
      } else if (entry.kind === 'symlink') {
        await clearPlace(target);
        await symlink(entry.linkpath, target);
        await lutimes(target, entry.mtime, entry.mtime);
      }
    }
  } finally {
    await file?.handle.close().catch(() => { /* the unpack already failed: its error is the one to report */ });
  }
}

/** Put a file sent by itself at its place: moved there, its staging directory being on the same filesystem. */
async function putFile(staged, target) {
  await clearPlace(target);
  await rename(staged, target);
  await chmod(target, SENT_FILE_MODE);
}

/**
 * Unpack checked parts into the run's folders, in their order,
 * `folderDir(name)` each folder's directory on the host (made, empty,
 * before). Modes, symbolic links, empty folders and times are kept; a
 * folder's mode and time are set after the last part, so that a read-only
 * one takes what a later part puts in it.
 * @param {{ name: string, folder: string, rel: string | null, file: string }[]} parts - as `checkInput` answered them
 * @param {(folder: string) => string} folderDir
 */
export async function unpackInput(parts, folderDir) {
  const dirs = [];
  for (const part of parts) {
    try {
      const root = folderDir(part.folder);
      if (part.rel === null) await unpackArchive(part.file, root, dirs);
      else await putFile(part.file, path.join(root, part.rel));
    } catch (err) {
      throw wrapAppError(isAppError(err) ? err.code : 'INTERNAL_ERROR', `${partText(part.name)} could not be unpacked`, err);
    }
  }
  dirs.sort((a, b) => b.depth - a.depth);
  for (const d of dirs) {
    await chmod(d.target, d.mode & KEPT_MODE_BITS);
    await utimes(d.target, d.mtime, d.mtime);
  }
}
