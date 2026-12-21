import { useEffect } from 'react';
import { useParams } from 'react-router-dom';

import { useEscapeLeavesWorkload } from '../../hooks/useEscapeLeavesWorkload.js';
import { useRunnerStore } from '../../store/runnerStore.js';
import RunnerPage from './RunnerPage.jsx';

/**
 * `/runner/:name` (docs/specs/UI-RUNNER.md): the runner the page shows is the one its
 * row marks in the left panel; Escape leaves for the host overview.
 */
export default function RunnerRoute() {
  const { name } = useParams();
  const decodedName = name ? decodeURIComponent(name) : '';
  const select = useRunnerStore((s) => s.select);
  const deselect = useRunnerStore((s) => s.deselect);

  useEffect(() => {
    if (!decodedName) return undefined;
    select(decodedName);
    return () => deselect();
  }, [decodedName, select, deselect]);

  useEscapeLeavesWorkload();

  /* Keyed by the runner: what the page holds (its actions' errors, an open dialog) is this runner's. */
  return <RunnerPage key={decodedName} name={decodedName} />;
}
