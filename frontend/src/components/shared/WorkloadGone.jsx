import { SearchX } from 'lucide-react';

import { ButtonLink } from './Button.jsx';

/**
 * The page of a workload that does not exist (docs/specs/UI.md, View Switching):
 * deleted elsewhere, or never there. It says so and offers the way back, the host
 * overview or `back` (`{ to, label }`: a run's runner); it never spins and never
 * leaves on its own.
 */
export default function WorkloadGone({ what, name, back }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
      <SearchX size={28} className="text-text-muted" aria-hidden />
      <p className="text-sm font-medium text-text-primary">
        No {what} named <span className="font-mono">{name}</span>
      </p>
      {back
        ? <ButtonLink to={back.to}>{back.label}</ButtonLink>
        : <ButtonLink to="/host/overview">Go to Host overview</ButtonLink>}
    </div>
  );
}
