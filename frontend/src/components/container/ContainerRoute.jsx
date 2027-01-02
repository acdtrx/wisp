import { useEffect, useState, lazy, Suspense } from 'react';
import { useParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';

import { useContainer, useContainerStore } from '../../store/containerStore.js';
import { useVmStore } from '../../store/vmStore.js';
import { useEscapeLeavesWorkload } from '../../hooks/useEscapeLeavesWorkload.js';
import { useFollowRename } from '../../hooks/useFollowRename.js';
import { brokenShown, isBroken } from '../../utils/brokenContainer.js';
import BrokenContainerPage from './BrokenContainerPage.jsx';

const ContainerOverviewPanel = lazy(() => import('./ContainerOverviewPanel.jsx'));

export default function ContainerRoute() {
  const { name } = useParams();
  const decodedName = name ? decodeURIComponent(name) : '';

  const selectContainer = useContainerStore((s) => s.select);
  const deselectContainer = useContainerStore((s) => s.deselect);
  const deselectVM = useVmStore((s) => s.deselect);

  /* The page's workload: its record, and while it exists its stats stream (selected),
   * which a broken one has not. */
  const { record, item } = useContainer(decodedName);
  const gone = record.status === 'gone';
  /* The broken row last shown, and the container a delete confirmed on its page is leaving. */
  const [lastBroken, setLastBroken] = useState(null);
  const [leaving, setLeaving] = useState(null);
  if (isBroken(item) && item !== lastBroken) setLastBroken(item);
  const brokenRow = brokenShown({
    item, last: lastBroken?.name === decodedName ? lastBroken : null, status: record.status, leaving: leaving === decodedName,
  });
  const broken = brokenRow != null;
  useEffect(() => {
    if (!decodedName || gone) return;
    deselectVM();
    selectContainer(decodedName, { stats: !broken });
    return () => {
      deselectContainer();
    };
  }, [decodedName, gone, broken, selectContainer, deselectContainer, deselectVM]);

  /* A rename made elsewhere: the gone page follows the container's uuid to its new name. */
  useFollowRename('container', decodedName, record, useContainerStore((s) => s.data));

  useEscapeLeavesWorkload();

  return (
    <Suspense
      fallback={<Loading />}
    >
      {/* Keyed by the container: what the page holds (its actions' errors, an open
          dialog) is this container's. */}
      {broken
        ? (
          <BrokenContainerPage
            key={decodedName}
            name={decodedName}
            reason={brokenRow.error}
            onDeleting={(deleting) => setLeaving(deleting ? decodedName : null)}
          />
        )
        : <ContainerOverviewPanel key={decodedName} name={decodedName} />}
    </Suspense>
  );
}

/** The body while the page loads. */
function Loading() {
  return (
    <div className="flex flex-1 items-center justify-center">
      <Loader2 size={24} className="animate-spin text-text-muted" />
    </div>
  );
}
