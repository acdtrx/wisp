import { Play, Square, RotateCcw } from 'lucide-react';

import { useContainerStore } from '../../store/containerStore.js';
import { CONTAINER_STATE_ICON_COLOR } from '../../utils/containerConstants.js';
import { shortImage } from '../../utils/formatters.js';
import ScheduledRestartBadge from './ScheduledRestartBadge.jsx';
import { getVmIcon, getDefaultContainerIconId } from '../shared/vmIcons.jsx';
import IconButton from '../shared/IconButton.jsx';
import WorkloadListItem from '../shared/WorkloadListItem.jsx';

export default function ContainerListItem({ container }) {
  const selectedContainer = useContainerStore((s) => s.selected);
  const startContainer = useContainerStore((s) => s.startContainer);
  const stopContainer = useContainerStore((s) => s.stopContainer);
  const restartContainer = useContainerStore((s) => s.restartContainer);
  const actionLoading = useContainerStore((s) => s.actions[container.name] ?? null);

  const isRunning = container.state === 'running';
  const isStopped = container.state === 'stopped' || container.state === 'unknown';
  const restartScheduled = isStopped && !!container.scheduledRestart;

  return (
    <WorkloadListItem
      type="container"
      name={container.name}
      to={`/container/${encodeURIComponent(container.name)}/overview`}
      selected={selectedContainer === container.name}
      icon={getVmIcon(container.iconId || getDefaultContainerIconId()).component}
      iconClass={CONTAINER_STATE_ICON_COLOR[container.state] || CONTAINER_STATE_ICON_COLOR.unknown}
      lit={isRunning}
      badges={(
        <>
          {container.updateAvailable && (
            <span
              className="shrink-0 rounded-full bg-status-warning-soft px-1.5 py-0.5 text-[10px] font-medium text-status-warning"
              title="A new image version is available. Restart to apply."
            >
              Update
            </span>
          )}
          {restartScheduled && <ScheduledRestartBadge scheduledRestart={container.scheduledRestart} />}
        </>
      )}
      subtitle={shortImage(container.image)}
      actions={(
        <>
          {isStopped && (
            <IconButton
              icon={Play}
              label="Start"
              title="Start"
              variant="positive"
              size="sm"
              disabled={!!actionLoading}
              onClick={(e) => { e.stopPropagation(); startContainer(container.name); }}
            />
          )}
          {(isRunning || restartScheduled) && (
            <IconButton
              icon={Square}
              label="Stop"
              title={restartScheduled ? 'Stop (cancel the scheduled restart)' : 'Stop'}
              variant="danger"
              size="sm"
              disabled={!!actionLoading}
              onClick={(e) => { e.stopPropagation(); stopContainer(container.name); }}
            />
          )}
          {isRunning && (
            <IconButton
              icon={RotateCcw}
              label="Restart"
              title="Restart"
              variant="plain"
              size="sm"
              disabled={!!actionLoading}
              onClick={(e) => { e.stopPropagation(); restartContainer(container.name); }}
            />
          )}
        </>
      )}
    />
  );
}
