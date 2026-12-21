import { useState } from 'react';
import { Play } from 'lucide-react';

import { useWorkloadBusy, workloadBusyReason } from '../../store/backgroundJobsStore.js';
import { useRunnerStore } from '../../store/runnerStore.js';
import { CONTAINER_STATE_ICON_COLOR } from '../../utils/containerConstants.js';
import { shortImage } from '../../utils/formatters.js';
import { getDefaultContainerIconId, getVmIcon } from '../shared/vmIcons.jsx';
import IconButton from '../shared/IconButton.jsx';
import WorkloadListItem from '../shared/WorkloadListItem.jsx';
import RunDialog from './RunDialog.jsx';

/**
 * A runner's row in the left panel (docs/specs/UI-RUNNER.md, In the shell): its icon,
 * green while a run is on, its name with "N running", and its shortened image. Its
 * hover action, Run, opens the Run dialog; it is off while a job holds the runner,
 * naming the job. In organize mode it is dragged, or moved by its section picker.
 */
export default function RunnerListItem({ runner }) {
  const selected = useRunnerStore((s) => s.selected);
  const [running, setRunning] = useState(false);
  const isOn = runner.runsOn > 0;
  const busy = workloadBusyReason(useWorkloadBusy({ type: 'runner', name: runner.name }));

  return (
    <WorkloadListItem
      type="runner"
      name={runner.name}
      to={`/runner/${encodeURIComponent(runner.name)}`}
      selected={selected === runner.name}
      icon={getVmIcon(runner.iconId || getDefaultContainerIconId()).component}
      iconClass={isOn ? CONTAINER_STATE_ICON_COLOR.running : CONTAINER_STATE_ICON_COLOR.stopped}
      lit={isOn}
      badges={isOn && (
        <span className="shrink-0 rounded-full bg-status-running-soft px-1.5 py-0.5 text-[10px] font-medium text-status-running">
          {runner.runsOn} running
        </span>
      )}
      subtitle={shortImage(runner.image)}
      actions={(
        <IconButton
          icon={Play}
          label={`Run ${runner.name}`}
          title="Run"
          variant="positive"
          size="sm"
          reason={busy}
          onClick={(e) => { e.stopPropagation(); setRunning(true); }}
        />
      )}
    >
      {/* The dialog is portaled, but its clicks bubble through React to the row: they stay in it. */}
      {running && (
        <span className="contents" onClick={(e) => e.stopPropagation()}>
          <RunDialog runner={runner.name} onClose={() => setRunning(false)} />
        </span>
      )}
    </WorkloadListItem>
  );
}
