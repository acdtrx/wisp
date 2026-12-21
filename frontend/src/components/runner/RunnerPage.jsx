import { useState } from 'react';
import { Loader2, Play, RefreshCw, Smile, Trash2 } from 'lucide-react';

import { updateRunner } from '../../api/runners.js';
import { useCommand } from '../../hooks/useCommand.js';
import { useWorkloadBusy, workloadBusyReason } from '../../store/backgroundJobsStore.js';
import { useRunner, useRunnerStore } from '../../store/runnerStore.js';
import { CONTAINER_STATE_ICON_COLOR } from '../../utils/containerConstants.js';
import { ButtonLink } from '../shared/Button.jsx';
import CommandErrors from '../shared/CommandErrors.jsx';
import ConfirmDialog from '../shared/ConfirmDialog.jsx';
import EnvironmentGroup from '../shared/EnvironmentGroup.jsx';
import ErrorBanner from '../shared/ErrorBanner.jsx';
import IconButton from '../shared/IconButton.jsx';
import IconPickerModal from '../shared/IconPickerModal.jsx';
import MoreMenu from '../shared/MoreMenu.jsx';
import RecordError from '../shared/RecordError.jsx';
import RecordGate from '../shared/RecordGate.jsx';
import WorkloadBody from '../shared/WorkloadBody.jsx';
import WorkloadGone from '../shared/WorkloadGone.jsx';
import { getDefaultContainerIconId, getVmIcon } from '../shared/vmIcons.jsx';
import RunnerAdvancedGroup from './RunnerAdvancedGroup.jsx';
import RunnerFoldersGroup from './RunnerFoldersGroup.jsx';
import RunnerImageGroup, { RunnerImageEditor } from './RunnerImageGroup.jsx';
import RunnerLimitsGroup from './RunnerLimitsGroup.jsx';
import RunnerNetworkGroup from './RunnerNetworkGroup.jsx';
import RunDialog from './RunDialog.jsx';
import RunnerRunsGroup from './RunnerRunsGroup.jsx';
import { LATER_RUNS_NOTE } from './runnerForms.js';
import { runIsOn, runsOnText, runStateText } from './runText.js';

/**
 * The runner's figures (UI-RUNNER.md, The runner's page): how many runs are on, and
 * the last run that ended, by its name and outcome.
 */
function RunnerFigures({ config, Form }) {
  const runs = config.runs ?? [];
  const on = runs.filter(runIsOn).length;
  const last = runs.find((r) => !runIsOn(r)) ?? null;
  return (
    <Form
      identity={[
        { label: 'Runs on', value: on > 0 ? String(on) : 'None', keep: true },
        { label: 'Last ended', value: last ? `${last.name} · ${runStateText(last)}` : 'None yet' },
      ]}
    />
  );
}

/**
 * A runner's page (docs/specs/UI-RUNNER.md): the header with how many runs are on and
 * its actions, its figures, then its groups. Every group shows the server's state as
 * text; an Edit opens a small form, a row's Remove acts at once. A runner deleted while
 * the page is open becomes the gone page.
 */
export default function RunnerPage({ name }) {
  const { record, config: loadedConfig, seed } = useRunner(name);
  const actionError = useRunnerStore((s) => s.errors[name] ?? null);
  const iconChanging = useRunnerStore((s) => !!s.iconChanges[name]);
  const store = useRunnerStore.getState;

  /* The page's actions (a row's Remove, an image update's job): their errors are the
   * page's, under the header. */
  const act = useCommand();
  /* The open dialog: 'run', 'delete', 'icon' or 'image'. */
  const [dialog, setDialog] = useState(null);

  /* A job on the runner holds it: what the server would refuse is off, naming the job. */
  const busyJob = useWorkloadBusy({ type: 'runner', name });
  const busy = workloadBusyReason(busyJob) ?? null;

  if (record.status === 'gone') return <WorkloadGone what="runner" name={name} />;

  const config = loadedConfig ?? seed;
  if (!config) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6">
        <RecordGate record={record} what={`runner ${name}`} loading={<Loader2 size={24} className="animate-spin text-text-muted" />}>
          {() => null}
        </RecordGate>
        {record.status === 'error' && <ButtonLink to="/host/overview" variant="ghost">Go to Host overview</ButtonLink>}
      </div>
    );
  }

  const runsOn = config.runs ? config.runs.filter(runIsOn).length : config.runsOn ?? 0;
  const IconComp = getVmIcon(config.iconId || getDefaultContainerIconId()).component;
  const patchRunner = (changes) => updateRunner(name, changes);
  const followImageUpdate = (ack) => act.run(async () => ack, { key: 'image', job: true, about: "Couldn't update the image" });

  const moreItems = [
    [
      { icon: Smile, label: 'Change icon', onClick: () => setDialog('icon'), reason: busy ?? undefined },
      { icon: RefreshCw, label: 'Update image', onClick: () => setDialog('image'), reason: busy ?? undefined },
    ],
    [
      { icon: Trash2, label: 'Delete', danger: true, onClick: () => setDialog('delete'), reason: busy ?? undefined },
    ],
  ];

  const groupProps = { config, busy, act, update: patchRunner };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-surface-border bg-surface-card px-4 py-1 lg:flex-nowrap lg:py-0">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className={`shrink-0 ${runsOn > 0 ? CONTAINER_STATE_ICON_COLOR.running : CONTAINER_STATE_ICON_COLOR.stopped}`} aria-hidden>
            {iconChanging ? <Loader2 size={18} className="animate-spin" /> : <IconComp size={18} className={runsOn > 0 ? 'wisp-lit-glyph' : undefined} />}
          </span>
          <h1 className="truncate text-sm font-semibold text-text-primary">{name}</h1>
          <span
            className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${runsOn > 0
              ? 'bg-status-running-soft text-status-running'
              : 'bg-surface text-text-muted'}`}
          >
            {runsOnText(runsOn)}
          </span>
          <span className="hidden shrink-0 text-xs text-text-muted sm:inline">Runner</span>
        </div>
        <div className="flex w-full shrink-0 items-center justify-end gap-1.5 pb-1 lg:w-auto lg:pb-0">
          <IconButton icon={Play} label="Run" variant="primary" size="lg" reason={busy ?? undefined} onClick={() => setDialog('run')} />
          <MoreMenu items={moreItems} />
        </div>
      </div>

      {(actionError || act.errors.length > 0 || (record.data != null && record.error)) && (
        <div className="shrink-0 space-y-1.5 border-b border-surface-border bg-surface px-4 py-2">
          <ErrorBanner error={actionError} onDismiss={() => store().dismissActionError(name)} />
          <CommandErrors commands={[act]} prefix={(_key, _cmd, about) => about} />
          {record.data != null && <RecordError record={record} what="runner" />}
        </div>
      )}

      <WorkloadBody figures={(Form) => (config.runs ? <RunnerFigures config={config} Form={Form} /> : <Form />)}>
        <RecordGate
          record={record}
          what="runner"
          loading={<div className="flex justify-center py-8 text-text-muted"><Loader2 size={20} className="animate-spin" /></div>}
        >
          {() => (
            <>
              <RunnerRunsGroup config={config} act={act} />
              <RunnerImageGroup config={config} busy={busy} onUpdate={() => setDialog('image')} />
              <EnvironmentGroup kind="Runner" note={LATER_RUNS_NOTE} {...groupProps} />
              <RunnerFoldersGroup {...groupProps} />
              <RunnerLimitsGroup {...groupProps} />
              <RunnerNetworkGroup {...groupProps} />
              <RunnerAdvancedGroup {...groupProps} />
            </>
          )}
        </RecordGate>
      </WorkloadBody>

      <ConfirmDialog
        open={dialog === 'delete'}
        title={`Delete ${name}?`}
        confirmLabel="Delete"
        onConfirm={() => { setDialog(null); store().deleteRunner(name); }}
        onCancel={() => setDialog(null)}
      >
        <p>
          The runner goes, with
          {runsOn > 0 ? ` its ${runsOn === 1 ? 'run that is on, killed,' : `${runsOn} runs that are on, killed,`} and` : ''}
          {' '}the records, logs and kept folders of its runs. This cannot be undone.
        </p>
      </ConfirmDialog>

      <IconPickerModal
        open={dialog === 'icon'}
        currentIconId={config.iconId || getDefaultContainerIconId()}
        onSelect={(iconId) => store().setRunnerIcon(name, iconId)}
        onClose={() => setDialog(null)}
      />

      {dialog === 'run' && <RunDialog runner={name} onClose={() => setDialog(null)} />}

      {dialog === 'image' && <RunnerImageEditor config={config} onStarted={followImageUpdate} onClose={() => setDialog(null)} />}
    </div>
  );
}
