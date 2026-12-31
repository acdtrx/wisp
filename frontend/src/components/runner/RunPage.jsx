import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Loader2, Square, Zap } from 'lucide-react';

import { killRun, runLogDownloadUrl, runLogsUrl, stopRun } from '../../api/runners.js';
import { useCommand } from '../../hooks/useCommand.js';
import { useNow } from '../../hooks/useNow.js';
import { useRecord } from '../../hooks/useRecord.js';
import { useWorkloadBusy, workloadBusyReason } from '../../store/backgroundJobsStore.js';
import { RECORD } from '../../store/records.js';
import { useRunStatsStore } from '../../store/runnerStore.js';
import { liveData } from '../../store/streamStore.js';
import CommandErrors from '../shared/CommandErrors.jsx';
import ConfirmDialog from '../shared/ConfirmDialog.jsx';
import ErrorBanner from '../shared/ErrorBanner.jsx';
import IconButton from '../shared/IconButton.jsx';
import LogViewer from '../shared/LogViewer.jsx';
import MoreMenu from '../shared/MoreMenu.jsx';
import RecordError from '../shared/RecordError.jsx';
import RecordGate from '../shared/RecordGate.jsx';
import Tab from '../shared/Tab.jsx';
import UsageFigures from '../shared/UsageFigures.jsx';
import WorkloadBody from '../shared/WorkloadBody.jsx';
import { WorkloadBusyContext } from '../shared/workloadBusy.js';
import WorkloadGone from '../shared/WorkloadGone.jsx';
import WorkloadHeader, { HeaderName, HeaderPill, HeaderTabs } from '../shared/WorkloadHeader.jsx';
import {
  RunFoldersGroup, RunNetworkGroup, RunRunGroup, RunStartedFromGroup, RunUsageGroup,
} from './RunGroups.jsx';
import { runIsOn, runLength, runStateText, runStateTone } from './runText.js';

/** The log stream's last frame says how the run ended: the divider the viewer shows for it. */
const logEnd = (frame) => (frame?.type === 'end' ? `the run ended: ${runStateText({ state: 'ended', ...frame })}` : null);

/** The command keys of the header's actions: their errors are one. */
const HEADER_ACTIONS = ['stop', 'kill'];

const STATE_PILL = {
  running: 'bg-status-running-soft text-status-running',
  failed: 'bg-status-stopped-soft text-status-stopped',
  ended: 'bg-surface text-text-muted',
};

/**
 * The run's figures (docs/specs/UI-RUNNER.md, A run's page): while it is on, its address
 * and LAN name from its record, and how long it has been on, CPU and memory from its
 * stream, laid out as a container's; once it ended, how it ended.
 */
function RunFigures({ run, Form }) {
  const stats = useRunStatsStore(liveData);
  const error = useRunStatsStore((s) => s.error);
  if (!runIsOn(run)) return <Form stoppedText={`${runStateText(run)}${run.endedAt ? ` after ${runLength(run)}` : ''}`} />;
  if (error) return <ErrorBanner error={error} prefix="Figures unavailable" />;
  if (run.state === 'starting') return <Form stoppedText="Starting…" />;
  return (
    <UsageFigures
      address={run.network?.ip}
      localName={run.mdnsHostname}
      stats={stats?.state === 'running' ? stats : null}
      Form={Form}
    />
  );
}

/**
 * A run's page (docs/specs/UI-RUNNER.md, A run's page): the header with its runner, its
 * name, label and state, and Stop and Kill; its figures; then its
 * groups. The page follows the run through its record, read again on each change of
 * its runner, and through its stats stream while it is on. A run removed while the page
 * is open, or never there, is the gone page with a way back to its runner; a runner
 * that is not there, as the run's read answers it, is the runner's gone page.
 */
export default function RunPage({ runner, name }) {
  const record = useRecord(RECORD.RUN, [runner, name]);
  const { tab } = useParams();
  const activeTab = tab === 'logs' ? 'logs' : 'overview';
  const act = useCommand();
  const [confirmKill, setConfirmKill] = useState(false);
  /* A job on its runner (an image update, a delete) holds the run's commands too: they are off, naming it. */
  const busy = workloadBusyReason(useWorkloadBusy({ type: 'runner', name: runner })) ?? null;

  const run = record.data;
  const on = run ? runIsOn(run) : false;
  const now = useNow(on);

  /* The stats stream while the run is on: it ends with the run. */
  const connect = useRunStatsStore((s) => s.connect);
  const disconnect = useRunStatsStore((s) => s.disconnect);
  useEffect(() => {
    if (!on) return undefined;
    connect(runner, name);
    return () => disconnect();
  }, [on, runner, name, connect, disconnect]);

  /* Gone: the run's own answer says whether its runner or only the run is not there. */
  if (record.status === 'gone' && record.goneCode === 'RUNNER_NOT_FOUND') return <WorkloadGone what="runner" name={runner} />;
  if (record.status === 'gone') {
    return <WorkloadGone what="run" name={name} back={{ to: `/runner/${encodeURIComponent(runner)}`, label: `Go to ${runner}` }} />;
  }

  const base = `/runner/${encodeURIComponent(runner)}/run/${encodeURIComponent(name)}`;
  const tone = run ? runStateTone(run) : 'ended';
  const stopping = !!run?.stopRequestedAt;

  /* The header's actions, Stop and Kill, share one error: the next of them clears it. */
  const headerAction = (key, send, about) => {
    for (const other of HEADER_ACTIONS) if (other !== key) act.dismiss(other);
    act.run(send, { key, about });
  };

  const moreItems = [[
    {
      icon: Zap,
      label: 'Kill',
      danger: true,
      onClick: () => setConfirmKill(true),
      reason: on ? busy ?? undefined : 'the run has ended',
      busy: act.isBusy('kill'),
    },
  ]];

  return (
    <WorkloadBusyContext value={busy}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <WorkloadHeader
          wrap
          actions={(
            <>
              {on && (
                <IconButton
                  icon={Square}
                  label={stopping ? 'Stopping' : 'Stop'}
                  variant="neutral"
                  size="lg"
                  reason={busy ?? undefined}
                  busy={act.isBusy('stop') || stopping}
                  onClick={() => headerAction('stop', () => stopRun(runner, name), "Couldn't stop the run")}
                />
              )}
              <MoreMenu items={moreItems} />
            </>
          )}
        >
          {/* On a phone the label and the tabs wrap under the names: the run's name is never cut, its runner's may be. */}
          <Link to={`/runner/${encodeURIComponent(runner)}`} className="min-w-0 truncate text-sm text-text-muted hoverable:hover:text-accent-text hoverable:hover:underline">
            {runner}
          </Link>
          <span aria-hidden className="text-text-muted">/</span>
          <HeaderName whole>{name}</HeaderName>
          {run?.label && <span className="min-w-0 max-w-48 truncate text-xs text-text-muted" title={run.label}>{run.label}</span>}
          {run && <HeaderPill tone={STATE_PILL[tone]}>{runStateText(run)}</HeaderPill>}
          <HeaderTabs label="Run tabs">
            <Tab to={`${base}/overview`} active={activeTab === 'overview'}>Overview</Tab>
            <Tab to={`${base}/logs`} active={activeTab === 'logs'}>Logs</Tab>
          </HeaderTabs>
        </WorkloadHeader>

        {(act.errors.length > 0 || (run != null && record.error)) && (
          <div className="shrink-0 space-y-1.5 border-b border-surface-border bg-surface px-4 py-2">
            <CommandErrors commands={[act]} prefix={(_key, _cmd, about) => about} />
            {run != null && <RecordError record={record} what="run" />}
          </div>
        )}

        {activeTab === 'logs' ? (
          <RecordGate record={record} what="run" loading={<Loader2 size={20} className="m-8 animate-spin text-text-muted" />}>
            {() => (
              <LogViewer
                url={runLogsUrl(runner, name)}
                endLine={logEnd}
                download={{ href: runLogDownloadUrl(runner, name), name: `${runner}-${name}.log`, label: "Download the run's log" }}
              />
            )}
          </RecordGate>
        ) : (
          <WorkloadBody figures={(Form) => (run ? <RunFigures run={run} Form={Form} /> : <Form />)}>
            <RecordGate
              record={record}
              what="run"
              loading={<div className="flex justify-center py-8 text-text-muted"><Loader2 size={20} className="animate-spin" /></div>}
            >
              {(data) => (
                <>
                  <RunRunGroup run={data} now={now} />
                  <RunUsageGroup run={data} />
                  <RunFoldersGroup run={data} />
                  <RunStartedFromGroup run={data} />
                  <RunNetworkGroup run={data} />
                </>
              )}
            </RecordGate>
          </WorkloadBody>
        )}

        <ConfirmDialog
          open={confirmKill}
          title={`Kill ${name}?`}
          confirmLabel="Kill"
          onConfirm={() => {
            setConfirmKill(false);
            headerAction('kill', () => killRun(runner, name), "Couldn't kill the run");
          }}
          onCancel={() => setConfirmKill(false)}
        >
          <p>Its processes get SIGKILL now, with no time to finish. Its kept folders stay as it leaves them.</p>
        </ConfirmDialog>
      </div>
    </WorkloadBusyContext>
  );
}

