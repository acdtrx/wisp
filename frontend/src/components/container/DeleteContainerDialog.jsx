import { useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { useContainerStore } from '../../store/containerStore.js';
import ConfirmDialog from '../shared/ConfirmDialog.jsx';

/**
 * The confirm of a container's delete, with the choice to keep its files. It closes at
 * once; the delete's failure is the container's action error, and its success leaves the
 * page for the host overview. `onDeleting(true)` says the delete is asked for,
 * `onDeleting(false)` that it failed.
 */
export default function DeleteContainerDialog({ name, onClose, onDeleting }) {
  const deleteContainer = useContainerStore((s) => s.deleteContainer);
  const navigate = useNavigate();
  const [deleteFiles, setDeleteFiles] = useState(true);

  const handleDelete = async () => {
    onClose();
    onDeleting?.(true);
    if (await deleteContainer(name, deleteFiles)) navigate('/host/overview');
    else onDeleting?.(false);
  };

  return (
    <ConfirmDialog open title={`Delete ${name}?`} confirmLabel="Delete" onConfirm={handleDelete} onCancel={onClose}>
      <p>The container, its settings and its logs are deleted. This cannot be undone.</p>
      <label className="mt-3 flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
        <input type="checkbox" checked={deleteFiles} onChange={(e) => setDeleteFiles(e.target.checked)} className="rounded-sm border-surface-border" />
        Also delete the files it keeps on this host
      </label>
      {!deleteFiles && (
        <p className="mt-2 text-xs text-text-muted">
          Its <span className="font-mono">files/</span> folder stays on the host, and a new container named &ldquo;{name}&rdquo;
          can&rsquo;t be created until that folder is moved or removed.
        </p>
      )}
    </ConfirmDialog>
  );
}
