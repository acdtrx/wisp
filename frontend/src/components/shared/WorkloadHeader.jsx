import { Loader2 } from 'lucide-react';

import IconButton from './IconButton.jsx';

/**
 * A workload page's header bar (docs/specs/UI.md, Workload pages): what the page shows
 * on the left (`children`, built from the parts below), its actions on the right. Below
 * `lg` the actions wrap to a row of their own; `wrap` lets the left side wrap too, its
 * tabs under its names, for a header whose name must never be cut (a run's).
 */
export default function WorkloadHeader({ actions, wrap = false, children }) {
  return (
    <div className="flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-surface-border bg-surface-card px-4 py-1 lg:flex-nowrap lg:py-0">
      <div className={`flex min-w-0 items-center ${wrap ? 'flex-wrap gap-x-2.5 gap-y-1' : 'gap-2.5'}`}>{children}</div>
      <div className="flex w-full shrink-0 items-center justify-end gap-1.5 pb-1 lg:w-auto lg:pb-0">{actions}</div>
    </div>
  );
}

/** The workload's icon in its state's colour, lit while it runs; a spinner while an icon change is on its way. */
export function HeaderIcon({ icon: Icon, colorClass, lit = false, changing = false }) {
  return (
    <span className={`shrink-0 ${colorClass}`} aria-hidden>
      {changing ? <Loader2 size={18} className="animate-spin" /> : <Icon size={18} className={lit ? 'wisp-lit-glyph' : undefined} />}
    </span>
  );
}

/** The page's name. A long one is cut; a `whole` one (a run's generated name, mono) never is. */
export function HeaderName({ whole = false, children }) {
  return (
    <h1 className={`text-sm font-semibold text-text-primary ${whole ? 'shrink-0 font-mono' : 'truncate'}`}>{children}</h1>
  );
}

/** The state pill: `tone` its colours (muted when none), `capitalize` for a state's raw word. */
export function HeaderPill({ tone, capitalize = false, children }) {
  return (
    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium${capitalize ? ' capitalize' : ''} ${tone ?? 'bg-surface text-text-muted'}`}>
      {children}
    </span>
  );
}

/** What kind of workload it is ("Container", "Linux VM"): shown from `sm` up. */
export function HeaderKind({ children }) {
  return <span className="hidden shrink-0 text-xs text-text-muted sm:inline">{children}</span>;
}

/** The page's tabs, named `label` for a screen reader; `from="lg"` shows them only from `lg` up. */
export function HeaderTabs({ label, from, children }) {
  return (
    <nav className={`${from === 'lg' ? 'hidden lg:flex' : 'flex'} border-l border-surface-border pl-2`} aria-label={label}>
      {children}
    </nav>
  );
}

/** A header action: an icon, busy while its command runs; `primary` for the page's main one. */
export function HeaderAction({ icon, label, onClick, reason, loading = false, primary = false }) {
  return (
    <IconButton icon={icon} label={label} reason={reason} busy={loading} variant={primary ? 'primary' : 'neutral'} size="lg" onClick={onClick} />
  );
}
