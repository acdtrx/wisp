/**
 * A run's input (docs/specs/RUNNERS.md, A run → What a start takes): one
 * `.tar.gz` whose top-level entries are the runner's folders. It is checked
 * whole before the run is named, and unpacked into the run's folders as its
 * launch's first step. Nothing is written outside the run's folders: no
 * entry may be absolute, leave its folder, be anything but a file, a folder
 * or a symbolic link, or pass through a symbolic link the archive makes.
 * An entry named `._<name>`, or under a folder so named, is left out before
 * any check: macOS's `tar` adds one beside each file with extended attributes.
 */
import { constants, createReadStream } from 'node:fs';
import { chmod, lstat, lutimes, mkdir, open, symlink, unlink, utimes } from 'node:fs/promises';
import path from 'node:path';
import { createGunzip } from 'node:zlib';

import { createAppError } from '../appErrors.js';

import { readTar, TarFormatError } from './tarArchive.js';

const ALLOWED_KINDS = new Set(['file', 'directory', 'symlink']);
/** Bits a file unpacked keeps: setuid and setgid are dropped, as the file belongs to the run's user, not the archive's. */
const KEPT_MODE_BITS = 0o1777;
/** The longest path, and path segment, an entry may have (Linux's PATH_MAX and NAME_MAX), in bytes. */
const PATH_MAX_BYTES = 4096;
const SEGMENT_MAX_BYTES = 255;
/** How much of an entry's path a refusal shows. */
const SHOWN_PATH_CHARS = 200;

/** An entry's path as a message shows it: cut short past SHOWN_PATH_CHARS. */
function shown(entryPath) {
  return entryPath.length > SHOWN_PATH_CHARS ? `${entryPath.slice(0, SHOWN_PATH_CHARS)}…` : entryPath;
}

function unsafe(entryPath, why) {
  return createAppError('RUNNER_INPUT_UNSAFE', `The input's entry "${shown(entryPath)}" ${why}`, shown(entryPath));
}

/** Refuse a path, or a link's target, longer than Linux takes, or with a segment that is. */
function checkLength(raw, value, what) {
  if (Buffer.byteLength(value) > PATH_MAX_BYTES) throw unsafe(raw, `has a ${what} longer than ${PATH_MAX_BYTES} bytes`);
  if (value.split('/').some((seg) => Buffer.byteLength(seg) > SEGMENT_MAX_BYTES)) {
    throw unsafe(raw, `has a ${what} with a name longer than ${SEGMENT_MAX_BYTES} bytes`);
  }
}

/**
 * An entry's path, relative and normalized (`spec/run.json`), or '' for the
 * archive's root (`./`). Absolute paths and paths that leave their folder
 * are refused.
 */
export function entryRelativePath(raw) {
  if (raw.startsWith('/')) throw unsafe(raw, 'has an absolute path');
  const segments = raw.split('/').filter((s) => s !== '' && s !== '.');
  if (segments.length === 0) return '';
  const normalized = path.posix.normalize(segments.join('/'));
  if (normalized === '.') return '';
  if (normalized === '..' || normalized.startsWith('../')) throw unsafe(raw, 'leaves the archive');
  if (normalized.split('/')[0] !== segments[0]) throw unsafe(raw, `leaves its folder "${segments[0]}"`);
  return normalized;
}

/** The entry is, or is under, one named `._<name>`: macOS's AppleDouble file, never part of an input. */
function isAppleDouble(raw) {
  return raw.split('/').some((seg) => seg.startsWith('._'));
}

/** The archive's tar events; the file's own errors (gone, unreadable) reach the reader, never go uncaught. */
function readEvents(archivePath) {
  const file = createReadStream(archivePath);
  const gunzip = createGunzip();
  file.on('error', (err) => gunzip.destroy(err));
  return readTar(file.pipe(gunzip));
}

function asInputError(err) {
  if (typeof err?.code === 'string' && err.code.startsWith('RUNNER_INPUT_')) return err;
  if (err instanceof TarFormatError || (typeof err?.code === 'string' && err.code.startsWith('Z_'))) {
    return createAppError('RUNNER_INPUT_INVALID', 'The input is not a .tar.gz that can be read', err.message);
  }
  return err;
}

/**
 * Check an input archive against the runner's folders, reading it whole.
 * Throws RUNNER_INPUT_INVALID, RUNNER_INPUT_UNSAFE or
 * RUNNER_INPUT_FOLDER_UNKNOWN, `raw` naming the entry (cut short).
 *
 * What it keeps while reading is the archive's folders and links, never its
 * files: a symbolic link may not be at a folder's path, nor be given twice,
 * nor have anything at its path or under it after it. A file given again
 * replaces the one before, as when unpacked.
 * @param {string} archivePath
 * @param {{ name: string }[]} folders
 */
export async function checkInputArchive(archivePath, folders) {
  const names = new Set(folders.map((f) => f.name));
  const dirs = new Set();
  const links = new Set();
  try {
    for await (const event of readEvents(archivePath)) {
      if (event.type !== 'entry') continue;
      const { path: raw, kind } = event.entry;
      if (isAppleDouble(raw)) continue;
      checkLength(raw, raw, 'path');
      if (kind === 'symlink') checkLength(raw, event.entry.linkpath ?? '', 'link target');
      const rel = entryRelativePath(raw);
      if (rel === '') continue;
      const [top, ...rest] = rel.split('/');
      if (!names.has(top)) {
        throw createAppError('RUNNER_INPUT_FOLDER_UNKNOWN', `The input's entry "${raw}" is in "${top}", which is not one of the runner's folders`, raw);
      }
      if (rest.length === 0 && kind !== 'directory') {
        throw createAppError('RUNNER_INPUT_FOLDER_UNKNOWN', `The input's entry "${raw}" is at the top level as a ${kind}: only the runner's folders are`, raw);
      }
      if (!ALLOWED_KINDS.has(kind)) throw unsafe(raw, `is a ${kind}: only files, folders and symbolic links are taken`);
      const segments = rel.split('/');
      for (let i = 1; i < segments.length; i++) {
        const prefix = segments.slice(0, i).join('/');
        if (links.has(prefix)) throw unsafe(raw, `is under "${shown(prefix)}", a symbolic link`);
        dirs.add(prefix);
      }
      if (links.has(rel)) throw unsafe(raw, 'is given twice, once as a symbolic link');
      if (kind === 'symlink') {
        if (dirs.has(rel)) throw unsafe(raw, 'is given twice, once as a symbolic link');
        links.add(rel);
      } else if (kind === 'directory') {
        dirs.add(rel);
      }
    }
  } catch (err) {
    throw asInputError(err);
  }
}

/**
 * Unpack a checked input archive into the run's folders, `folderDir(name)`
 * each one's directory on the host (made, empty, before). Modes, symbolic
 * links, empty folders and times are kept; a folder's mode and time are set
 * once everything in it is written.
 * @param {string} archivePath
 * @param {(folder: string) => string} folderDir
 */
export async function extractInputArchive(archivePath, folderDir) {
  const dirs = [];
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
      const rel = entryRelativePath(entry.path);
      if (rel === '') continue;
      const [top, ...rest] = rel.split('/');
      const target = rest.length ? path.join(folderDir(top), ...rest) : folderDir(top);
      if (entry.kind === 'directory') {
        await mkdir(target, { recursive: true, mode: 0o700 });
        dirs.push({ target, mode: entry.mode, mtime: entry.mtime, depth: rest.length });
      } else if (entry.kind === 'file') {
        await mkdir(path.dirname(target), { recursive: true, mode: 0o755 });
        const handle = await open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
        file = { handle, target, mode: entry.mode, mtime: entry.mtime };
      } else if (entry.kind === 'symlink') {
        await mkdir(path.dirname(target), { recursive: true, mode: 0o755 });
        // A file given before at its path is replaced, as tar does (the check refuses a folder there).
        const existing = await lstat(target).catch(() => null /* nothing there yet */);
        if (existing && !existing.isDirectory()) await unlink(target);
        await symlink(entry.linkpath, target);
        await lutimes(target, entry.mtime, entry.mtime);
      }
    }
  } finally {
    await file?.handle.close().catch(() => { /* the unpack already failed: its error is the one to report */ });
  }
  dirs.sort((a, b) => b.depth - a.depth);
  for (const d of dirs) {
    await chmod(d.target, d.mode & KEPT_MODE_BITS);
    await utimes(d.target, d.mtime, d.mtime);
  }
}
