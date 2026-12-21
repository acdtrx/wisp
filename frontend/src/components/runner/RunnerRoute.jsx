import { useEffect } from 'react';
import { useParams } from 'react-router-dom';

import { useEscapeLeavesWorkload } from '../../hooks/useEscapeLeavesWorkload.js';
import { useRunnerStore } from '../../store/runnerStore.js';
import RunnerPage from './RunnerPage.jsx';
import RunPage from './RunPage.jsx';

/**
 * `/runner/:name` and `/runner/:name/run/:run/:tab?` (docs/specs/UI-RUNNER.md): the
 * runner the page shows, or the runner of the run it shows, is the one its row marks in
 * the left panel; Escape leaves for the host overview.
 */
export default function RunnerRoute() {
  const { name, run } = useParams();
  const decodedName = name ? decodeURIComponent(name) : '';
  const decodedRun = run ? decodeURIComponent(run) : '';
  const select = useRunnerStore((s) => s.select);
  const deselect = useRunnerStore((s) => s.deselect);

  useEffect(() => {
    if (!decodedName) return undefined;
    select(decodedName);
    return () => deselect();
  }, [decodedName, select, deselect]);

  useEscapeLeavesWorkload();

  /* Keyed by what it shows: what the page holds (its actions' errors, an open dialog) is that runner's or run's. */
  if (decodedRun) return <RunPage key={`${decodedName}/${decodedRun}`} runner={decodedName} name={decodedRun} />;
  return <RunnerPage key={decodedName} name={decodedName} />;
}
