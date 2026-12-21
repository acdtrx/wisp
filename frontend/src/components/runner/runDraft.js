import { rowId } from '../../hooks/editorValues.js';

/**
 * The Run dialog's draft (docs/specs/UI-RUNNER.md, The Run dialog), pure: a label, an
 * input, the variables for this run, and the start they make. Every field is optional.
 */

/** The longest label a start takes (API-RUNNERS.md, POST …/runs). */
export const LABEL_MAX = 200;

export const defaultRunDraft = () => ({ label: '', input: null, env: [] });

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
 * as `{ NAME: value }`, the input file; each left out when empty.
 */
export function runStart(draft) {
  const start = {};
  const label = draft.label.trim();
  if (label) start.label = label;
  const rows = draft.env.filter((row) => row.key.trim() !== '');
  if (rows.length > 0) start.env = Object.fromEntries(rows.map((row) => [row.key.trim(), row.value]));
  if (draft.input) start.input = draft.input;
  return start;
}

/** The line under the input naming the runner's folders it may fill. */
export function inputFoldersText(folders) {
  const names = folders.map((f) => f.name);
  if (names.length === 1) return `Its top level is the folder ${names[0]}: what it holds is put there before the run starts.`;
  return `Its top level holds the folders ${names.slice(0, -1).join(', ')} or ${names.at(-1)}: what each holds is put in that folder before the run starts.`;
}
