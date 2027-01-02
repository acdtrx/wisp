import { useRunnerStore } from '../../store/runnerStore.js';
import ConfirmDialog from '../shared/ConfirmDialog.jsx';

/** What goes of the runs that are on, `runsOn` of them; how many is not known of a broken runner's. */
function runsThatAreOn(runsOn) {
  if (runsOn == null) return ' any run that is on, killed, and';
  if (runsOn === 0) return '';
  return ` its ${runsOn === 1 ? 'run that is on, killed,' : `${runsOn} runs that are on, killed,`} and`;
}

/**
 * The confirm of a runner's delete, naming what goes. It closes at once; the delete's
 * failure is the runner's action error, and its success makes the page the gone page.
 */
export default function DeleteRunnerDialog({ name, runsOn, onClose }) {
  const deleteRunner = useRunnerStore((s) => s.deleteRunner);
  return (
    <ConfirmDialog
      open
      title={`Delete ${name}?`}
      confirmLabel="Delete"
      onConfirm={() => { onClose(); deleteRunner(name); }}
      onCancel={onClose}
    >
      <p>
        The runner goes, with{runsThatAreOn(runsOn)} the records, logs and kept folders of its runs. This cannot be undone.
      </p>
    </ConfirmDialog>
  );
}
