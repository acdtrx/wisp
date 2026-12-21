import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';

import { hasOpenLayer } from '../lib/layers.js';

/**
 * Escape on a workload's page (a VM's, a container's, a runner's or a run's) leaves it
 * for the host overview (docs/specs/UI.md, Keyboard Shortcuts). An open layer takes
 * Escape first, and a key typed in a form control is the control's: an inline edit
 * cancels, the page stays.
 */
export function useEscapeLeavesWorkload() {
  const navigate = useNavigate();
  useEffect(() => {
    const handler = (e) => {
      if (e.key !== 'Escape') return;
      if (hasOpenLayer()) return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      navigate('/host/overview');
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [navigate]);
}
