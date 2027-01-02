import { useRunnerStore } from '../../store/runnerStore.js';
import BrokenWorkloadPage from '../shared/BrokenWorkloadPage.jsx';
import DeleteRunnerDialog from './DeleteRunnerDialog.jsx';

/** The page of a broken runner (docs/specs/UI-RUNNER.md, The runner's page). */
export default function BrokenRunnerPage({ name, reason }) {
  const deleteRunning = useRunnerStore((s) => s.actions[name] === 'delete');
  const actionError = useRunnerStore((s) => s.errors[name] ?? null);
  const dismissActionError = useRunnerStore((s) => s.dismissActionError);

  return (
    <BrokenWorkloadPage
      type="runner"
      name={name}
      reason={reason}
      deleteRunning={deleteRunning}
      actionError={actionError}
      onDismissError={() => dismissActionError(name)}
      deleteDialog={(onClose) => <DeleteRunnerDialog name={name} onClose={onClose} />}
    >
      Repair its <span className="font-mono">runner.json</span> on the server, and it is a runner again. Or delete it
      here and make it again.
    </BrokenWorkloadPage>
  );
}
