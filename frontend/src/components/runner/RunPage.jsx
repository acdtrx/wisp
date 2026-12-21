import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Loader2, Square, Zap } from 'lucide-react';

import { killRun, runLogDownloadUrl, runLogsUrl, stopRun } from '../../api/runners.js';
import { useCommand } from '../../hooks/useCommand.js';
import { useNow } from '../../hooks/useNow.js';
import { useRecord } from '../../hooks/useRecord.js';
import { RECORD } from '../../store/records.js';
import { useRunStatsStore } from '../../store/runnerStore.js';
import { liveData } from '../../store/streamStore.js';
import { formatDecimal, formatMemory, formatMemoryOf, formatUptimeMs } from '../../utils/formatters.js';
import CommandErrors from '../shared/CommandErrors.jsx';
import ConfirmDialog from '../shared/ConfirmDialog.jsx';
import ErrorBanner from '../shared/ErrorBanner.jsx';
import { PERCENT_SLOT } from '../shared/FiguresRow.jsx';
import IconButton from '../shared/IconButton.jsx';
import LogViewer from '../shared/LogViewer.jsx';
import MoreMenu from '../shared/MoreMenu.jsx';
import RecordError from '../shared/RecordError.jsx';
import RecordGate from '../shared/RecordGate.jsx';
import Tab from '../shared/Tab.jsx';
import WorkloadBody from '../shared/WorkloadBody.jsx';
import WorkloadGone from '../shared/WorkloadGone.jsx';
import {
  DownloadOutputLink, RunFoldersGroup, RunNetworkGroup, RunRunGroup, RunStartedFromGroup, RunUsageGroup, runHasOutput,
} from './RunGroups.jsx';
import { runIsOn, runLength, runStateText, runStateTone } from './runText.js';

const MEMORY_SLOT = '999 / 999 MB';

/** The log stream's last frame says how the run ended: the divider the viewer shows for it. */
const logEnd = (frame) => (frame?.type === 'end' ? `the run ended: ${runStateText({ state: 'ended', ...frame })}` : null);

const STATE_PILL = {
  running: 'bg-status-running-soft text-status-running',
  failed: 'bg-status-stopped-soft text-status-stopped',
  ended: 'bg-surface text-text-muted',
};

/**
 * The run's figures (UI-RUNNER.md, A run's page): while it is on, its address, LAN name
 * and how long it has been on from its record and its stream, then CPU and memory from
 * its stream, laid out as a container's; once it ended, how it ended.
 */
function RunFigures({ run, Form }) {
  const stats = useRunStatsStore(liveData);
  const error = useRunStatsStore((s) => s.error);
  if (!runIsOn(run)) return <Form stoppedText={`${runStateText(run)}${run.endedAt ? ` after ${runLength(run)}` : ''}`} />;
  if (error) return <ErrorBanner error={error} prefix="Figures unavailable" />;
  if (run.state === 'starting') return <Form stoppedText="Starting…" />;
  const running = stats?.state === 'running' ? stats : null;
  const cpu = running?.cpuPercent ?? null;
  const used = running?.memoryUsageMiB ?? null;
  const limit = running?.memoryLimitMiB || null;
  const uptime = running ? formatUptimeMs(running.uptime) : '—';
  return (
    <Form
      identity={[
        { label: 'Address', value: run.network?.ip || null, mono: true, copy: true },
        { label: 'Local name', value: run.mdnsHostname || null },
        { label: 'Uptime', value: uptime === '—' ? null : uptime, prefix: 'up', keep: true },
      ]}
      live={[
        { label: 'CPU', value: cpu == null ? null : `${formatDecimal(cpu)}%`, slot: PERCENT_SLOT, percent: cpu },
        {
          label: 'Memory',
          value: used == null ? null : limit ? formatMemoryOf(used, limit) : formatMemory(used),
          slot: MEMORY_SLOT,
          percent: used != null && limit ? (used / limit) * 100 : null,
        },
      ]}
    />
  );
}

/**
 * A run's page (docs/specs/UI-RUNNER.md, A run's page): the header with its runner, its
 * name, label and state, and Stop, Download output and Kill; its figures; then its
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

  const moreItems = [[
    { icon: Zap, label: 'Kill', danger: true, onClick: () => setConfirmKill(true), reason: on ? undefined : 'the run has ended' },
  ]];

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-surface-border bg-surface-card px-4 py-1 lg:flex-nowrap lg:py-0">
        {/* On a phone the tabs wrap under the names: the run's name is never cut, its runner's may be. */}
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <Link to={`/runner/${encodeURIComponent(runner)}`} className="min-w-0 truncate text-sm text-text-muted hoverable:hover:text-accent-text hoverable:hover:underline">
            {runner}
          </Link>
          <span aria-hidden className="text-text-muted">/</span>
          <h1 className="shrink-0 font-mono text-sm font-semibold text-text-primary">{name}</h1>
          {run?.label && <span className="hidden max-w-48 truncate text-xs text-text-muted sm:inline" title={run.label}>{run.label}</span>}
          {run && (
            <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${STATE_PILL[tone]}`}>{runStateText(run)}</span>
          )}
          <nav className="flex border-l border-surface-border pl-2" aria-label="Run tabs">
            <Tab to={`${base}/overview`} active={activeTab === 'overview'}>Overview</Tab>
            <Tab to={`${base}/logs`} active={activeTab === 'logs'}>Logs</Tab>
          </nav>
        </div>
        <div className="flex w-full shrink-0 items-center justify-end gap-1.5 pb-1 lg:w-auto lg:pb-0">
          {on && (
            <IconButton
              icon={Square}
              label={stopping ? 'Stopping' : 'Stop'}
              variant="neutral"
              size="lg"
              busy={act.isBusy('stop') || stopping}
              onClick={() => act.run(() => stopRun(runner, name), { key: 'stop', about: "Couldn't stop the run" })}
            />
          )}
          {run && !on && runHasOutput(run) && <DownloadOutputLink run={run} size="lg" variant="neutral" />}
          <MoreMenu items={moreItems} />
        </div>
      </div>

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
          act.run(() => killRun(runner, name), { key: 'kill', about: "Couldn't kill the run" });
        }}
        onCancel={() => setConfirmKill(false)}
      >
        <p>Its processes get SIGKILL now, with no time to finish. Its kept folders stay as it leaves them.</p>
      </ConfirmDialog>
    </div>
  );
}

