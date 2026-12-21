import { useNavigate } from 'react-router-dom';

import { useUiStore } from '../../store/uiStore.js';
import SectionPickerButton from '../sidebar/SectionPickerButton.jsx';

/**
 * A workload's row in the left panel (docs/specs/UI.md, Left Panel): its icon in its
 * state's colour (`iconClass`, `lit` while it runs), its name with `badges` after it,
 * and `subtitle` under it. A click opens `to`; its hover `actions` (shown at all times
 * below `lg`) act on it. In organize mode it is dragged as `{ type, name }`, or moved by
 * its section picker, and has no actions. `children` are rendered inside the row (a
 * dialog its action opens).
 */
export default function WorkloadListItem({
  type, name, to, selected, icon: Icon, iconClass, lit = false, badges, subtitle, actions, children,
}) {
  const organizeMode = useUiStore((s) => s.organizeMode);
  const navigate = useNavigate();

  const handleDragStart = (e) => {
    if (!organizeMode) return;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-wisp-workload', JSON.stringify({ type, name }));
  };

  return (
    <div
      onClick={() => { if (!organizeMode) navigate(to); }}
      draggable={organizeMode}
      onDragStart={handleDragStart}
      className={`group flex items-center gap-3 px-4 py-2.5 transition-colors duration-150 ${
        organizeMode ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
      } ${
        selected && !organizeMode
          ? 'bg-surface-card border-l-2 border-l-accent'
          : 'hover:bg-surface-card'
      }`}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <Icon size={14} className={`shrink-0 ${iconClass} ${lit ? 'wisp-lit-glyph' : ''}`} />
          <span className="truncate text-sm font-medium text-text-primary">{name}</span>
          {badges}
        </div>
        <p className="mt-0.5 truncate text-[11px] text-text-muted">{subtitle}</p>
      </div>

      {organizeMode ? (
        <div className="flex shrink-0 items-center gap-0.5">
          <SectionPickerButton type={type} name={name} />
        </div>
      ) : (
        <div className="flex shrink-0 items-center gap-0.5 hoverable:lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100 transition-opacity duration-150">
          {actions}
        </div>
      )}
      {children}
    </div>
  );
}
