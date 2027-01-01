/**
 * A run's input (docs/specs/RUNNERS.md, Folders and A run): a start's parts,
 * staged and checked as they arrive, before the run is named, and their
 * unpacking, its launch's first step, both in the order sent. Nothing is
 * written outside the run's folders, whatever a part or an entry is named or
 * links to. An entry named `._<name>`, or under a folder so named, is left out
 * before any check.
 */
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { chmod, lutimes, mkdir, open, rename, rm, symlink, unlink, utimes } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { pipeline as pipelineDone } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

import { createAppError, wrapAppError } from '../appErrors.js';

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
 * segment or names no file. Without `folderNames` any folder's name is taken:
 * all but that rule can be checked before the runner's folders are known.
 * @param {string} name
 * @param {Set<string>} [folderNames]
 * @returns {{ name: string, folder: string, rel: string | null }}
 */
export function partTarget(name, folderNames = null) {
  const what = partText(name);
  if (name.startsWith('/')) throw unsafe(what, 'has an absolute path');
  const slash = name.indexOf('/');
  const folder = slash === -1 ? name : name.slice(0, slash);
  if (folderNames && !folderNames.has(folder)) {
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

/** What a refusal calls each kind of entry. */
const KIND_TEXT = { file: 'a file', directory: 'a folder', symlink: 'a symbolic link' };

/** What the parts checked so far put at each path under the run's folders (`<folder>/<path>`). */
class InputTree {
  kinds = new Map();

  /**
   * Take what `what` puts at `target`. Refused under a file or a symbolic
   * link, and when a folder and a file or a link meet at one path, whichever
   * came first. A file or a link replaces a file or a link.
   */
  put(what, target, kind) {
    for (let i = target.indexOf('/'); i !== -1; i = target.indexOf('/', i + 1)) {
      const above = target.slice(0, i);
      const there = this.kinds.get(above);
      if (there === undefined) this.kinds.set(above, 'directory');
      else if (there !== 'directory') throw unsafe(what, `is under "${shown(above)}", ${KIND_TEXT[there]} the input makes`);
    }
    const there = this.kinds.get(target);
    if (there !== undefined && (there === 'directory') !== (kind === 'directory')) {
      throw unsafe(what, `is ${KIND_TEXT[kind]} at the path of ${KIND_TEXT[there]} the input makes`);
    }
    this.kinds.set(target, kind);
  }
}

/** Check one folder's archive, `gunzip` giving its content, whole, and take its entries into `tree`. */
async function checkArchive({ name, folder }, gunzip, tree) {
  try {
    for await (const event of readTar(gunzip)) {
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
 * The input of one start, staged in `dir`, a directory of its own. Each part is
 * checked from the bytes that arrive, so nothing staged is read again before
 * the run is named. What the check finds does not depend on the runner's
 * folders, which can change while the input comes in: `checkedFor` compares
 * the parts' names with those the run starts with.
 */
export class RunInput {
  #dir;
  #parts = [];
  #tree = new InputTree();
  /** What the check refused first: no later part's content is checked, only staged. */
  #refusal = null;

  /** @param {string} dir - empty, and the input's from here on: `discard` removes it */
  constructor(dir) {
    this.#dir = dir;
  }

  /**
   * Stage the next part, in the order sent, checking it as it comes. Throws
   * only when it cannot be received: a part the check refuses is read to its
   * end, and `checkedFor` throws the refusal.
   * @param {string} name
   * @param {import('node:stream').Readable} source
   */
  async receive(name, source) {
    const file = path.join(this.#dir, String(this.#parts.length));
    const staged = createWriteStream(file, { mode: 0o600, flags: 'wx' });
    const folder = this.#checkName(name);
    let archive = null;
    let checked = null;
    if (folder !== null) {
      // The source waits for the slower of the disk and the check. Piped, not a
      // pipeline: a check that stops part way lets the rest flow to the disk.
      archive = source.pipe(createGunzip());
      checked = checkArchive({ name, folder }, archive, this.#tree)
        .catch((err) => { this.#refusal ??= err; })
        .finally(() => archive.destroy());
    }
    try {
      await pipelineDone(source, staged);
    } catch (err) {
      archive?.destroy(); // a source that broke off never ends it
      throw err;
    } finally {
      await checked;
    }
    this.#parts.push({ name, file, sizeBytes: staged.bytesWritten });
  }

  /**
   * Check a part's name, and for one file what it meets at its path. Answers
   * the folder whose archive the part is, or null when its content needs no
   * check: it is one file, or the input is refused already.
   */
  #checkName(name) {
    if (this.#refusal) return null;
    try {
      const { folder, rel } = partTarget(name);
      if (rel === null) return folder;
      this.#tree.put(partText(name), `${folder}/${rel}`, 'file');
    } catch (err) {
      this.#refusal = err;
    }
    return null;
  }

  /**
   * The input, as a run of a runner with these folders takes it, or null when
   * it has no part. Throws RUNNER_INPUT_INVALID, RUNNER_INPUT_UNSAFE,
   * RUNNER_INPUT_FOLDER_UNKNOWN or VALIDATION_FAILED, its message naming the
   * part, and the entry: for a part's name first, then for what one holds.
   * @param {{ name: string }[]} folders
   * @returns {{ parts: { name: string, sizeBytes: number }[], unpack: (folderDir: (folder: string) => string) => Promise<void>, discard: () => Promise<void> } | null}
   */
  checkedFor(folders) {
    const names = new Set(folders.map((f) => f.name));
    const parts = this.#parts.map((part) => ({ ...part, ...partTarget(part.name, names) }));
    if (this.#refusal) throw this.#refusal;
    if (parts.length === 0) return null;
    return {
      parts: parts.map(({ name, sizeBytes }) => ({ name, sizeBytes })),
      unpack: (folderDir) => unpackInput(parts, folderDir),
      discard: () => this.discard(),
    };
  }

  /** Remove what is staged; done twice, it changes nothing. */
  async discard() {
    await rm(this.#dir, { recursive: true, force: true });
  }
}

/** Make `target`'s place: the folders on the way made, and a file or a link that is there removed, never followed. */
async function clearPlace(target) {
  await mkdir(path.dirname(target), { recursive: true, mode: 0o755 });
  try {
    await unlink(target);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

/**
 * A staged archive's tar events. The file's own errors (gone, unreadable) reach
 * the reader, and a reader that stops early closes the file.
 */
function readEvents(archivePath) {
  const gunzip = createGunzip();
  pipeline(createReadStream(archivePath), gunzip, () => {});
  return readTar(gunzip);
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
 * @param {{ name: string, folder: string, rel: string | null, file: string }[]} parts - checked, each with its place (`partTarget`)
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
      throw wrapAppError('INTERNAL_ERROR', `${partText(part.name)} could not be unpacked`, err);
    }
  }
  dirs.sort((a, b) => b.depth - a.depth);
  for (const d of dirs) {
    await chmod(d.target, d.mode & KEPT_MODE_BITS);
    await utimes(d.target, d.mtime, d.mtime);
  }
}
