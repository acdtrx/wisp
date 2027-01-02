import { useContainerStore } from '../../store/containerStore.js';
import BrokenWorkloadPage from '../shared/BrokenWorkloadPage.jsx';
import DeleteContainerDialog from './DeleteContainerDialog.jsx';

/** The page of a broken container (docs/specs/UI-CONTAINER.md, The page). `onDeleting`: the delete dialog's. */
export default function BrokenContainerPage({ name, reason, onDeleting }) {
  const deleteRunning = useContainerStore((s) => s.actions[name] === 'delete');
  const actionError = useContainerStore((s) => s.errors[name] ?? null);
  const dismissActionError = useContainerStore((s) => s.dismissActionError);

  return (
    <BrokenWorkloadPage
      type="container"
      name={name}
      reason={reason}
      deleteRunning={deleteRunning}
      actionError={actionError}
      onDismissError={() => dismissActionError(name)}
      deleteDialog={(onClose) => <DeleteContainerDialog name={name} onClose={onClose} onDeleting={onDeleting} />}
    >
      Repair its <span className="font-mono">container.json</span> on the server, and it is a container again. Or
      delete it here and restore it from a backup.
    </BrokenWorkloadPage>
  );
}
