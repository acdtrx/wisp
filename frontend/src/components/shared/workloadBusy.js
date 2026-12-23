import { createContext } from 'react';

/*
 * Why the workload a page shows takes no change now: the reason its running job gives
 * (docs/FRONTEND-RULES.md, Row state and errors), or null. The workload's page provides
 * it, and what opens over the page reads it: an editor's Save and a confirm's button go
 * off with the page's own controls, also when they were opened before the job began.
 * Null outside a workload's page.
 */
export const WorkloadBusyContext = createContext(null);
