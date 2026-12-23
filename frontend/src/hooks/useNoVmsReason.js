import { RECORD } from '../store/records.js';
import { useRecord } from './useRecord.js';

/**
 * Why no VM can be created or started on this host (it has no KVM), or undefined. A host
 * not read yet, or whose read failed, is not said to lack it.
 */
export function useNoVmsReason() {
  const host = useRecord(RECORD.HOST_INFO).data;
  return host?.canRunVms === false
    ? 'this host cannot run VMs (KVM, its virtualization, is off or not there)'
    : undefined;
}
