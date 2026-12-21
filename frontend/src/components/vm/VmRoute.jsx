import { useEffect } from 'react';
import { useParams } from 'react-router-dom';

import OverviewPanel from './OverviewPanel.jsx';
import { useVm, useVmStore } from '../../store/vmStore.js';
import { useContainerStore } from '../../store/containerStore.js';
import { useEscapeLeavesWorkload } from '../../hooks/useEscapeLeavesWorkload.js';
import { useFollowRename } from '../../hooks/useFollowRename.js';

export default function VmRoute() {
  const { name } = useParams();
  const decodedName = name ? decodeURIComponent(name) : '';

  const selectVM = useVmStore((s) => s.select);
  const deselectVM = useVmStore((s) => s.deselect);
  const deselectContainer = useContainerStore((s) => s.deselect);

  /* The page's workload: its record, and while it exists its stats stream (selected). */
  const { record } = useVm(decodedName);
  const gone = record.status === 'gone';
  useEffect(() => {
    if (!decodedName || gone) return;
    deselectContainer();
    selectVM(decodedName);
    return () => {
      deselectVM();
    };
  }, [decodedName, gone, selectVM, deselectVM, deselectContainer]);

  /* A rename made elsewhere: the gone page follows the VM's uuid to its new name. */
  useFollowRename('vm', decodedName, record, useVmStore((s) => s.data));

  useEscapeLeavesWorkload();

  return (
    /* Keyed by the VM: what the page holds (its actions' errors, an open dialog) is this
       VM's. */
    <OverviewPanel key={decodedName} name={decodedName} />
  );
}
