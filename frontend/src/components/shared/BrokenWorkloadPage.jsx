import { useState } from 'react';
import { FileWarning, Trash2 } from 'lucide-react';

import { useWorkloadBusy, workloadBusyReason } from '../../store/backgroundJobsStore.js';
import { CONTAINER_STATE_ICON_COLOR } from '../../utils/containerConstants.js';
import ErrorBanner from './ErrorBanner.jsx';
import IconButton from './IconButton.jsx';
import { getDefaultContainerIconId, getVmIcon } from './vmIcons.jsx';
import { WorkloadBusyContext } from './workloadBusy.js';
import WorkloadHeader, { HeaderIcon, HeaderKind, HeaderName, HeaderPill } from './WorkloadHeader.jsx';

const KIND = { container: 'Container', runner: 'Runner' };

/**
 * The page of a broken container or runner (docs/specs/UI-CONTAINER.md, The page;
 * docs/specs/UI-RUNNER.md, The runner's page): that Wisp cannot read its record, the
 * `reason`, what can be done (`children`), and Delete, the one action it has.
 *
 * @param {object} props
 * @param {'container' | 'runner'} props.type
 * @param {string} props.name
 * @param {string} props.reason — the list row's `error`
 * @param {boolean} props.deleteRunning — its delete, asked for from this page, runs
 * @param {string | null} props.actionError — why the delete failed
 * @param {() => void} props.onDismissError
 * @param {(onClose: () => void) => React.ReactNode} props.deleteDialog — the delete's confirm, open
 * @param {React.ReactNode} props.children
 */
export default function BrokenWorkloadPage({ type, name, reason, deleteRunning, actionError, onDismissError, deleteDialog, children }) {
  const [deleting, setDeleting] = useState(false);
  const busy = workloadBusyReason(useWorkloadBusy({ type, name })) ?? null;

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
          <HeaderKind>{KIND[type]}</HeaderKind>
        </WorkloadHeader>

        {actionError && (
          <div className="shrink-0 border-b border-surface-border bg-surface px-4 py-2">
            <ErrorBanner error={actionError} onDismiss={onDismissError} />
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex min-h-full max-w-md flex-col items-center justify-center px-6 py-8 text-center">
            <span className="mb-4 flex size-12 items-center justify-center rounded-full bg-status-stopped-soft text-status-stopped" aria-hidden>
              <FileWarning size={22} />
            </span>
            <h2 className="font-display text-xl font-semibold text-text-primary">Wisp can&rsquo;t read this {type}&rsquo;s record</h2>
            <p className="mt-2 max-w-full text-sm break-words text-text-secondary">{reason}</p>
            <p className="mt-4 text-sm text-text-secondary">{children}</p>
          </div>
        </div>

        {deleting && deleteDialog(() => setDeleting(false))}
      </div>
    </WorkloadBusyContext>
  );
}
