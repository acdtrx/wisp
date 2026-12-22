import { rowId } from '../../hooks/editorValues.js';

/**
 * The Run dialog's draft (docs/specs/UI-RUNNER.md, The Run dialog), pure: a label, what
 * is picked for each of the runner's folders, the variables for this run, and the start
 * they make. Every field is optional.
 */

/** The longest label a start takes (API-RUNNERS.md, POST …/runs). */
export const LABEL_MAX = 200;

export const defaultRunDraft = () => ({ label: '', input: {}, env: [] });

/** What the draft has picked for a folder: its archive, a `File`. */
export const folderInput = (draft, folder) => (Object.hasOwn(draft.input, folder) ? draft.input[folder] : { archive: null });

/** The draft with `picked` (some of `folderInput`'s fields) for a folder. */
export const withFolderInput = (draft, folder, picked) => ({
  ...draft, input: { ...draft.input, [folder]: { ...folderInput(draft, folder), ...picked } },
});

/** A new variable's row. */
export const emptyEnvRow = () => ({ id: rowId(), key: '', value: '' });

/**
 * What keeps the draft from being started, by field: a label too long, a variable
 * with a value and no name, two variables of one name. A row with neither is ignored.
 */
export function runDraftProblems(draft) {
  const problems = {};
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
 * as `{ NAME: value }`, and the input's parts, folder by folder in the runner's order;
 * each left out when empty.
 */
export function runStart(draft, folders) {
  const start = {};
  const label = draft.label.trim();
  if (label) start.label = label;
  const rows = draft.env.filter((row) => row.key.trim() !== '');
  if (rows.length > 0) start.env = Object.fromEntries(rows.map((row) => [row.key.trim(), row.value]));
  const parts = folders.flatMap(({ name }) => {
    const { archive } = folderInput(draft, name);
    return archive ? [{ name, file: archive }] : [];
  });
  if (parts.length > 0) start.parts = parts;
  return start;
}
