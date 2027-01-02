import { useState } from 'react';
import { Play } from 'lucide-react';

import { useWorkloadBusy, workloadBusyReason } from '../../store/backgroundJobsStore.js';
import { useRunnerStore } from '../../store/runnerStore.js';
import { CONTAINER_STATE_ICON_COLOR } from '../../utils/containerConstants.js';
import { isBroken, workloadLine } from '../../utils/brokenWorkload.js';
import { getDefaultContainerIconId, getVmIcon } from '../shared/vmIcons.jsx';
import IconButton from '../shared/IconButton.jsx';
import WorkloadListItem from '../shared/WorkloadListItem.jsx';
import RunDialog from './RunDialog.jsx';

/**
 * A runner's row in the left panel (docs/specs/UI.md, Left Panel): its icon,
 * green while a run is on, its name with "N running", and its shortened image. Its
 * hover action, Run, opens the Run dialog; it is off while a job holds the runner,
 * naming the job. A broken runner's icon is red, its line says so, and it has no action.
 * In organize mode it is dragged, or moved by its section picker.
 */
export default function RunnerListItem({ runner }) {
  const selected = useRunnerStore((s) => s.selected);
  const [running, setRunning] = useState(false);
  const broken = isBroken(runner);
  const isOn = runner.runsOn > 0;
  const state = broken ? 'broken' : isOn ? 'running' : 'stopped';
  const busy = workloadBusyReason(useWorkloadBusy({ type: 'runner', name: runner.name }));

  return (
    <WorkloadListItem
      type="runner"
      name={runner.name}
      to={`/runner/${encodeURIComponent(runner.name)}`}
      selected={selected === runner.name}
      icon={getVmIcon(runner.iconId || getDefaultContainerIconId()).component}
      iconClass={CONTAINER_STATE_ICON_COLOR[state]}
      lit={isOn}
      badges={isOn && (
        <span className="shrink-0 rounded-full bg-status-running-soft px-1.5 py-0.5 text-[10px] font-medium text-status-running">
          {runner.runsOn} running
        </span>
      )}
      subtitle={workloadLine(runner)}
      actions={!broken && (
        <IconButton
          icon={Play}
          label={`Run ${runner.name}`}
          title="Run"
          variant="positive"
          size="sm"
          reason={busy}
          onClick={() => setRunning(true)}
        />
      )}
    >
      {running && <RunDialog runner={runner.name} onClose={() => setRunning(false)} />}
    </WorkloadListItem>
  );
}
