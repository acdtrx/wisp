import { Play, Square, RotateCcw } from 'lucide-react';

import { useNoVmsReason } from '../../hooks/useNoVmsReason.js';
import { useVmStore } from '../../store/vmStore.js';
import { getVmIcon, getDefaultIconId } from '../shared/vmIcons.jsx';
import { formatMemory } from '../../utils/formatters.js';
import IconButton from '../shared/IconButton.jsx';
import WorkloadListItem from '../shared/WorkloadListItem.jsx';

/** Icon color by VM state (matches OverviewPanel title bar). */
const STATE_ICON_COLOR = {
  running: 'text-status-running',
  blocked: 'text-status-running',
  paused: 'text-status-warning',
  pmsuspended: 'text-status-warning',
  shutdown: 'text-status-transition',
  shutoff: 'text-text-secondary',
  crashed: 'text-status-stopped',
  nostate: 'text-text-secondary',
};

export default function VMListItem({ vm }) {
  const selectedVM = useVmStore((s) => s.selected);
  const startVM = useVmStore((s) => s.startVM);
  const stopVM = useVmStore((s) => s.stopVM);
  const rebootVM = useVmStore((s) => s.rebootVM);
  const actionLoading = useVmStore((s) => s.actions[vm.name] ?? null);
  const noVms = useNoVmsReason();

  const isRunning = vm.state === 'running' || vm.state === 'blocked';
  const isStopped = vm.state === 'shutoff' || vm.state === 'nostate';
  const isPaused = vm.state === 'paused' || vm.state === 'pmsuspended';
  const staleBinary = !!vm.staleBinary;
  const pendingRestart = !!vm.pendingRestart;

  return (
    <WorkloadListItem
      type="vm"
      name={vm.name}
      to={`/vm/${encodeURIComponent(vm.name)}/overview`}
      selected={selectedVM === vm.name}
      icon={getVmIcon(vm.iconId || getDefaultIconId(vm.profile)).component}
      iconClass={STATE_ICON_COLOR[vm.state] || STATE_ICON_COLOR.nostate}
      lit={isRunning}
      badges={(staleBinary || pendingRestart) && (
        <span
          className="inline-block h-2 w-2 shrink-0 rounded-full bg-status-warning"
          title={pendingRestart
            ? 'Restart required: saved changes apply on the next start'
            : 'Restart required: qemu binary was updated after this VM started'}
        />
      )}
      subtitle={`${vm.vcpus} vCPU / ${formatMemory(vm.memoryMiB)}`}
      actions={(
        <>
          {isStopped && (
            <IconButton
              icon={Play}
              label="Start"
              title="Start"
              variant="positive"
              size="sm"
              reason={noVms}
              disabled={!!actionLoading}
              onClick={() => startVM(vm.name)}
            />
          )}
          {isRunning && (
            <IconButton
              icon={Square}
              label="Stop"
              title="Stop"
              variant="danger"
              size="sm"
              disabled={!!actionLoading}
              onClick={() => stopVM(vm.name)}
            />
          )}
          {(isRunning || isPaused) && (
            <IconButton
              icon={RotateCcw}
              label="Reboot"
              title={staleBinary ? 'Reboot (qemu binary updated since VM started)' : 'Reboot'}
              variant="plain"
              size="sm"
              disabled={!!actionLoading || isPaused}
              onClick={() => rebootVM(vm.name)}
              badge={staleBinary && <span className="absolute -top-0.5 -right-0.5 h-1.5 w-1.5 rounded-full bg-status-warning" />}
            />
          )}
        </>
      )}
    />
  );
}
