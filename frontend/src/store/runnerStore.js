import * as runnerApi from '../api/runners.js';
import { TOPIC } from '../../../shared/wireNames.js';
import { RECORD } from './records.js';
import { createWorkloadStore } from './workloadStore.js';

const runners = createWorkloadStore({
  listTopic: TOPIC.RUNNERS,
  record: RECORD.RUNNER,
  seed: (item) => ({ name: item.name, type: 'runner', image: item.image, iconId: item.iconId, runsOn: item.runsOn }),
  /* The list moves when a run starts or ends, ahead of the record's read. */
  listFields: ['runsOn'],
  commands: ({ job, icon }) => ({
    deleteRunner: (name) => job(name, 'delete', () => runnerApi.deleteRunner(name)),
    /* The header's icon: one of the header's actions, sharing its error slot. */
    setRunnerIcon: (name, iconId) => icon(name, () => runnerApi.updateRunner(name, { iconId })),
  }),
});

/** The runners (`data`: the `runners` topic's list), the runner a page shows, and the
 *  runner commands. */
export const useRunnerStore = runners.useStore;

/** Runner `name` as its page shows it: its record, with the list's live fields over it. */
export const useRunner = runners.useWorkload;
