/**
 * The image's working directory inside one of a run's folders
 * (docs/specs/RUNNERS.md, Folders): made in the run's copy, as the run's
 * user, before the task is. What is missing there runc makes as root: the
 * run cannot write in it, nor Wisp remove what it holds.
 */
import { chmod, lstat, mkdir } from 'node:fs/promises';
import path from 'node:path';

import { createAppError, wrapAppError } from '../appErrors.js';

/**
 * Where the working directory is among the run's folders: the folder, and
 * the segments under it. Null when it is a folder's own path, or outside
 * every folder.
 * @param {{ name: string, containerPath: string }[]} folders - as the run's record holds them
 * @param {string} workingDir - the task's, cleaned: no `.` or `..` segment
 * @returns {{ folder: string, segments: string[] } | null}
 */
export function workingDirPlace(folders, workingDir) {
  const at = `${workingDir}/`;
  const folder = folders.find((f) => at.startsWith(`${f.containerPath}/`));
  if (!folder) return null;
  const segments = at.slice(folder.containerPath.length).split('/').filter((s) => s !== '');
  return segments.length > 0 ? { folder: folder.name, segments } : null;
}

/** Make `dir` in `parent`, which the start may have sent read-only: its mode is as it was after. */
async function makeIn(parent, dir) {
  const { mode } = await lstat(parent);
  if (mode & 0o200) {
    await mkdir(dir, { mode: 0o755 });
    return;
  }
  await chmod(parent, (mode & 0o7777) | 0o200);
  try {
    await mkdir(dir, { mode: 0o755 });
  } finally {
    await chmod(parent, mode & 0o7777);
  }
}

/**
 * Make what is missing of the working directory in the run's folders,
 * `folderDir(name)` each folder's directory on the host. A folder that is
 * there is left as it is. Anything else there, or on the way, came with the
 * start and is refused RUNNER_INPUT_UNSAFE, a symbolic link never followed;
 * so is a folder there, or on the way, that its owner cannot enter.
 * @param {{ name: string, containerPath: string }[]} folders
 * @param {string} workingDir - cleaned, as `workingDirPlace` takes it
 * @param {(folder: string) => string} folderDir
 */
export async function makeWorkingDir(folders, workingDir, folderDir) {
  const place = workingDirPlace(folders, workingDir);
  if (!place) return;
  let parent = folderDir(place.folder);
  let at = place.folder;
  const failed = (err) => wrapAppError('INTERNAL_ERROR', `The image's working directory "${workingDir}" could not be made at "${at}"`, err);
  const enterable = (st) => {
    if (st.mode & 0o100) return;
    const mode = (st.mode & 0o7777).toString(8).padStart(4, '0');
    throw createAppError('RUNNER_INPUT_UNSAFE', `The input has a folder at "${at}" that its owner cannot enter (mode ${mode}), where the image's working directory "${workingDir}" has to be: send it with a mode its owner can enter`);
  };
  enterable(await lstat(parent).catch((err) => { throw failed(err); }));
  for (const segment of place.segments) {
    const dir = path.join(parent, segment);
    at += `/${segment}`;
    let there = null;
    try {
      there = await lstat(dir);
    } catch (err) {
      if (err.code !== 'ENOENT') throw failed(err);
    }
    if (there && !there.isDirectory()) {
      const kind = there.isSymbolicLink() ? 'a symbolic link' : 'a file';
      throw createAppError('RUNNER_INPUT_UNSAFE', `The input has ${kind} at "${at}", where the image's working directory "${workingDir}" has to be: send a folder there, or nothing`);
    }
    if (there) enterable(there);
    else await makeIn(parent, dir).catch((err) => { throw failed(err); });
    parent = dir;
  }
}
