import { rowId } from '../../hooks/editorValues.js';

/**
 * The Run dialog's draft (docs/specs/UI-RUNNER.md, The Run dialog), pure: a label, what
 * is picked for each of the runner's folders, the variables for this run, and the start
 * they make. Every field is optional.
 */

/** The longest label a start takes (backend/src/routes/runners.js, LABEL_MAX_CHARS). */
export const LABEL_MAX = 200;

export const defaultRunDraft = () => ({ label: '', input: {}, env: [] });

/** The most archives and files one start takes (backend/src/lib/runners/runInput.js,
 *  INPUT_MAX_PARTS). */
const PARTS_MAX = 100;

/** What the draft has picked for a folder: its archive, a `File` or null, and its files. */
export const folderInput = (draft, folder) => (Object.hasOwn(draft.input, folder) ? draft.input[folder] : { archive: null, files: [] });

/** `files` with `added` after them, a file of a name already there replaced: each goes to the folder's top under its name. */
export const addFiles = (files, added) => [...new Map([...files, ...added].map((f) => [f.name, f])).values()];

/** The draft with `picked` (some of `folderInput`'s fields) for a folder. */
export const withFolderInput = (draft, folder, picked) => ({
  ...draft, input: { ...draft.input, [folder]: { ...folderInput(draft, folder), ...picked } },
});

/** A new variable's row. */
export const emptyEnvRow = () => ({ id: rowId(), key: '', value: '' });

/** What is picked for a folder, as a start's parts: `{ name, file }`, the archive first. */
function folderParts(draft, folder) {
  const { archive, files } = folderInput(draft, folder);
  return [...(archive ? [{ name: folder, file: archive }] : []), ...files.map((file) => ({ name: `${folder}/${file.name}`, file }))];
}

/**
 * What keeps the draft from being started, by field: a label too long, more parts than
 * a start takes, a part's name with a `"` (browsers send `%22` in its place), a variable
 * with a value and no name, two variables of one name. A row with neither is ignored.
 */
export function runDraftProblems(draft) {
  const problems = {};
  const parts = Object.keys(draft.input).flatMap((folder) => folderParts(draft, folder));
  const quoted = parts.find((part) => part.name.includes('"'));
  if (quoted) problems.input = `A browser cannot send ${quoted.name} under its name, which has a ": remove or rename it.`;
  else if (parts.length > PARTS_MAX) problems.input = `A start takes at most ${PARTS_MAX} archives and files: send a folder's files as its archive.`;
  if (draft.label.trim().length > LABEL_MAX) problems.label = `A label is at most ${LABEL_MAX} characters.`;
  const seen = new Set();
  for (const row of draft.env) {
    const key = row.key.trim();
    if (key === '' && row.value === '') continue;
    if (key === '') problems.env = 'Each variable needs a name.';
    else if (seen.has(key)) problems.env = `Two variables are named ${key}.`;
    seen.add(key);
  }
  return problems;
}

/**
 * The start the draft makes (`startRun`'s argument): the label trimmed, the variables
 * as `{ NAME: value }`, and the input's parts, folder by folder in the runner's order,
 * each folder's archive before its files; each left out when empty.
 */
export function runStart(draft, folders) {
  const start = {};
  const label = draft.label.trim();
  if (label) start.label = label;
  const rows = draft.env.filter((row) => row.key.trim() !== '');
  if (rows.length > 0) start.env = Object.fromEntries(rows.map((row) => [row.key.trim(), row.value]));
  const parts = folders.flatMap(({ name }) => folderParts(draft, name));
  if (parts.length > 0) start.parts = parts;
  return start;
}
