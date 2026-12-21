import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Play } from 'lucide-react';

import { useRunnerStore } from '../../store/runnerStore.js';
import { useUiStore } from '../../store/uiStore.js';
import { CONTAINER_STATE_ICON_COLOR } from '../../utils/containerConstants.js';
import { shortImage } from '../../utils/formatters.js';
import { getDefaultContainerIconId, getVmIcon } from '../shared/vmIcons.jsx';
import IconButton from '../shared/IconButton.jsx';
import SectionPickerButton from '../sidebar/SectionPickerButton.jsx';
import RunDialog from './RunDialog.jsx';

/**
 * A runner's row in the left panel (docs/specs/UI-RUNNER.md, In the shell): its icon,
 * green while a run is on, its name with "N running", and its shortened image. Its
 * hover action, Run, opens the Run dialog. In organize mode it is dragged, or moved by
 * its section picker.
 */
export default function RunnerListItem({ runner }) {
  const selected = useRunnerStore((s) => s.selected);
  const organizeMode = useUiStore((s) => s.organizeMode);
  const navigate = useNavigate();
  const [running, setRunning] = useState(false);

  const isSelected = selected === runner.name;
  const isOn = runner.runsOn > 0;
  const WorkloadIcon = getVmIcon(runner.iconId || getDefaultContainerIconId()).component;

  const handleSelect = () => {
    if (organizeMode) return;
    navigate(`/runner/${encodeURIComponent(runner.name)}`);
  };

  const handleDragStart = (e) => {
    if (!organizeMode) return;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-wisp-workload', JSON.stringify({ type: 'runner', name: runner.name }));
  };

  return (
    <div
      onClick={handleSelect}
      draggable={organizeMode}
      onDragStart={handleDragStart}
      className={`group flex items-center gap-3 px-4 py-2.5 transition-colors duration-150 ${
        organizeMode ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
      } ${
        isSelected && !organizeMode
          ? 'bg-surface-card border-l-2 border-l-accent'
          : 'hover:bg-surface-card'
      }`}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <WorkloadIcon
            size={14}
            className={`shrink-0 ${isOn ? `${CONTAINER_STATE_ICON_COLOR.running} wisp-lit-glyph` : CONTAINER_STATE_ICON_COLOR.stopped}`}
          />
          <span className="truncate text-sm font-medium text-text-primary">{runner.name}</span>
          {isOn && (
            <span className="shrink-0 rounded-full bg-status-running-soft px-1.5 py-0.5 text-[10px] font-medium text-status-running">
              {runner.runsOn} running
            </span>
          )}
        </div>
        <p className="mt-0.5 truncate text-[11px] text-text-muted">{shortImage(runner.image)}</p>
      </div>

      {organizeMode ? (
        <div className="flex shrink-0 items-center gap-0.5">
          <SectionPickerButton type="runner" name={runner.name} />
        </div>
      ) : (
        <div className="flex shrink-0 items-center gap-0.5 hoverable:lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100 transition-opacity duration-150">
          <IconButton
            icon={Play}
            label={`Run ${runner.name}`}
            title="Run"
            variant="positive"
            size="sm"
            onClick={(e) => { e.stopPropagation(); setRunning(true); }}
          />
        </div>
      )}
      {/* The dialog is portaled, but its clicks bubble through React to the row: they stay in it. */}
      {running && (
        <span className="contents" onClick={(e) => e.stopPropagation()}>
          <RunDialog runner={runner.name} onClose={() => setRunning(false)} />
        </span>
      )}
    </div>
  );
}
