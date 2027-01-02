import { useState } from 'react';
import { FileWarning, Trash2 } from 'lucide-react';

import { useWorkloadBusy, workloadBusyReason } from '../../store/backgroundJobsStore.js';
import { useContainerStore } from '../../store/containerStore.js';
import { CONTAINER_STATE_ICON_COLOR } from '../../utils/containerConstants.js';
import ErrorBanner from '../shared/ErrorBanner.jsx';
import IconButton from '../shared/IconButton.jsx';
import { getDefaultContainerIconId, getVmIcon } from '../shared/vmIcons.jsx';
import { WorkloadBusyContext } from '../shared/workloadBusy.js';
import WorkloadHeader, { HeaderIcon, HeaderKind, HeaderName, HeaderPill } from '../shared/WorkloadHeader.jsx';
import DeleteContainerDialog from './DeleteContainerDialog.jsx';

/**
 * The page of a broken container (docs/specs/UI-CONTAINER.md, The page): that Wisp cannot
 * read its record, the `reason`, what can be done, and Delete, the one action it has.
 * `onDeleting`: the delete dialog's.
 */
export default function BrokenContainerPage({ name, reason, onDeleting }) {
  const [deleting, setDeleting] = useState(false);
  const deleteRunning = useContainerStore((s) => s.actions[name] === 'delete');
  const actionError = useContainerStore((s) => s.errors[name] ?? null);
  const dismissActionError = useContainerStore((s) => s.dismissActionError);
  const busy = workloadBusyReason(useWorkloadBusy({ type: 'container', name })) ?? null;

  return (
    <WorkloadBusyContext value={busy}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <WorkloadHeader
          actions={(
            <IconButton icon={Trash2} label="Delete" reason={busy} busy={deleteRunning} variant="neutral-danger" size="lg" onClick={() => setDeleting(true)} />
          )}
        >
          <HeaderIcon icon={getVmIcon(getDefaultContainerIconId()).component} colorClass={CONTAINER_STATE_ICON_COLOR.broken} />
          <HeaderName>{name}</HeaderName>
          <HeaderPill tone="bg-status-stopped-soft text-status-stopped">Broken</HeaderPill>
          <HeaderKind>Container</HeaderKind>
        </WorkloadHeader>

        {actionError && (
          <div className="shrink-0 border-b border-surface-border bg-surface px-4 py-2">
            <ErrorBanner error={actionError} onDismiss={() => dismissActionError(name)} />
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex min-h-full max-w-md flex-col items-center justify-center px-6 py-8 text-center">
            <span className="mb-4 flex size-12 items-center justify-center rounded-full bg-status-stopped-soft text-status-stopped" aria-hidden>
              <FileWarning size={22} />
            </span>
            <h2 className="font-display text-xl font-semibold text-text-primary">Wisp can&rsquo;t read this container&rsquo;s record</h2>
            <p className="mt-2 max-w-full text-sm break-words text-text-secondary">{reason}</p>
            <p className="mt-4 text-sm text-text-secondary">
              Repair its <span className="font-mono">container.json</span> on the server, and it is a container again. Or
              delete it here and restore it from a backup.
            </p>
          </div>
        </div>

        {deleting && <DeleteContainerDialog name={name} onClose={() => setDeleting(false)} onDeleting={onDeleting} />}
      </div>
    </WorkloadBusyContext>
  );
}
