import { formatCommandLine, parseCommandLine } from '../../utils/commandLine.js';

/**
 * The runner page's group editors and the New runner form, pure: each one's values
 * from the runner's record, what its Save sends for them, and what keeps them from
 * being saved (docs/specs/UI-RUNNER.md). A form sends only the fields that changed
 * (`changedFields`).
 */

/** What every runner form says: an edit reaches later runs only (docs/specs/RUNNERS.md, The runner). */
export const LATER_RUNS_NOTE = 'Runs that are on keep what they started with: the change reaches the next run.';

const blank = (value) => value === '' || value == null;
const isPositive = (value) => Number.isFinite(Number(value)) && Number(value) > 0;
const isWholePositive = (value) => isPositive(value) && Number.isInteger(Number(value));

/* ---- New runner ---- */

/** The New runner form's draft: the only state of a runner being created. */
export const defaultRunnerDraft = () => ({ name: '', image: '' });

/** What keeps the draft from being created, by field (none: an empty object). */
export function runnerDraftProblems(draft) {
  const problems = {};
  if (draft.name.trim() === '') problems.name = 'A name is required.';
  if (draft.image.trim() === '') problems.image = 'An image is required.';
  return problems;
}

/** The create request (`POST /api/runners`) for the draft: the rest is set on its page. */
export const createRunnerBody = (draft) => ({ name: draft.name.trim(), image: draft.image.trim() });

/* ---- Image ---- */

export const imageProblems = (form) => (form.image.trim() === '' ? { image: 'An image is required.' } : {});

/** The image update's request: the image to move to, or none to pull the runner's own again. */
export function imageUpdateSent(form, current) {
  const image = form.image.trim();
  return image === current ? null : image;
}

/* ---- Folders ---- */

export function folderForm(folder) {
  return folder
    ? { name: folder.name, containerPath: folder.containerPath, keep: folder.keep === true }
    : { name: '', containerPath: '', keep: false };
}

export const folderSent = (form) => ({ name: form.name.trim(), containerPath: form.containerPath.trim(), keep: form.keep });

/**
 * What keeps a folder from being saved, beside its field: a name, and a path in the
 * container. Two folders with one name or one path, or one inside another's path, are
 * the server's to refuse: its message stays in the form.
 */
export function folderProblems(form) {
  const problems = {};
  if (form.name.trim() === '') problems.name = 'A name is required.';
  else if (form.name.includes('/')) problems.name = 'A name is one folder, with no "/".';
  const path = form.containerPath.trim();
  if (path === '') problems.containerPath = 'A path in the container is required.';
  else if (!path.startsWith('/')) problems.containerPath = 'The path starts with "/".';
  return problems;
}

/** The runner's folders as the PATCH takes them, each with its `keep`. */
const storedFolders = (folders) => (folders ?? []).map((f) => ({ name: f.name, containerPath: f.containerPath, keep: f.keep === true }));

/** The runner's folders with the one named `name` replaced by `folder` (`name` null:
 *  added at the end): the whole list the PATCH takes. A folder is found by its name, so
 *  an edit lands on its folder however the list changed meanwhile. */
export function foldersWith(folders, name, folder) {
  const list = storedFolders(folders);
  return name == null ? [...list, folder] : list.map((f) => (f.name === name ? folder : f));
}

/** The runner's folders without the one named `name`. */
export const foldersWithout = (folders, name) => storedFolders(folders).filter((f) => f.name !== name);

/* ---- Limits ---- */

export function limitsForm(runner) {
  return {
    cpuLimit: runner.cpuLimit == null ? '' : String(runner.cpuLimit),
    memoryLimitMiB: runner.memoryLimitMiB == null ? '' : String(runner.memoryLimitMiB),
    stopGraceSeconds: String(runner.stopGraceSeconds),
    keepRuns: String(runner.keepRuns),
  };
}

/** The limits as numbers (none: null); a value that is not one is sent as typed, and is
 *  a problem. */
export function limitsSent(form) {
  const whole = (value) => (isWholePositive(value) ? Number(value) : String(value));
  return {
    cpuLimit: blank(form.cpuLimit) ? null : (isPositive(form.cpuLimit) ? Number(form.cpuLimit) : String(form.cpuLimit)),
    memoryLimitMiB: blank(form.memoryLimitMiB) ? null : whole(form.memoryLimitMiB),
    stopGraceSeconds: whole(form.stopGraceSeconds),
    keepRuns: whole(form.keepRuns),
  };
}

export function limitsProblems(form) {
  const problems = {};
  if (!blank(form.cpuLimit) && !isPositive(form.cpuLimit)) problems.cpuLimit = 'A CPU limit is a number of cores above 0.';
  if (!blank(form.memoryLimitMiB) && !isWholePositive(form.memoryLimitMiB)) {
    problems.memoryLimitMiB = 'A memory limit is a whole number of MB above 0.';
  }
  if (!isWholePositive(form.stopGraceSeconds)) problems.stopGraceSeconds = 'A whole number of seconds, 1 or more.';
  if (!isWholePositive(form.keepRuns)) problems.keepRuns = 'A whole number of runs, 1 or more.';
  return problems;
}

/* ---- Advanced ---- */

/** The command as one line of shell-style quoting. */
export const commandForm = (runner) => ({
  command: formatCommandLine(Array.isArray(runner.command) ? runner.command.map((arg) => String(arg ?? '')) : null),
});

function readCommand(text) {
  try {
    return { argv: parseCommandLine(text ?? '') };
  } catch (err) {
    return { problem: err.message };
  }
}

/** The command as its argv (none: null, the image's own); one that does not parse is
 *  sent as typed. */
export function commandSent(form) {
  const command = readCommand(form.command);
  return { command: command.problem ? form.command : (command.argv.length ? command.argv : null) };
}

export function commandProblems(form) {
  const command = readCommand(form.command);
  return command.problem ? { command: command.problem } : {};
}
