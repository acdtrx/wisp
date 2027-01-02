import { useEffect } from 'react';
import { Box, Monitor, Workflow } from 'lucide-react';

import { useRunnerStore } from '../../store/runnerStore.js';
import { useStatsStore } from '../../store/statsStore.js';
import { CONNECTION } from '../../store/streamStore.js';
import StatPill from '../shared/StatPill.jsx';
import ErrorBanner from '../shared/ErrorBanner.jsx';
import { formatDecimal } from '../../utils/formatters.js';

/** A count and its noun, for the Running pill's tooltip: "1 VM", "4 containers", "an unknown number of runs". */
const counted = (n, one, many) => (n == null ? `an unknown number of ${many}` : `${n} ${n === 1 ? one : many}`);

export default function HostStatsBar({ embedded = false }) {
  const { data: stats, connection, error, connect, disconnect, retry } = useStatsStore();
  /* The runs' count shows once a runner exists (docs/specs/UI.md, Top Bar). */
  const hasRunners = useRunnerStore((s) => (s.data?.length ?? 0) > 0);
  /* Refused, or reconnecting after a Retry with the refusal still unanswered. */
  const retrying = connection === CONNECTION.CONNECTING;
  const refusal = connection === CONNECTION.REFUSED || (retrying && error) ? error : null;

  useEffect(() => {
    connect();
    return () => disconnect();
  }, [connect, disconnect]);

  if (!stats) {
    // The events stream's state shows here: connecting, or ended because Wisp refused it.
    const loader = refusal ? (
      <ErrorBanner className="min-w-0 py-0.5" error={refusal} prefix="Live updates stopped" onRetry={retry} retrying={retrying} />
    ) : (
      <span className="text-xs text-text-muted whitespace-nowrap">
        {error ? 'Stats unavailable' : connection === CONNECTION.OPEN ? 'Loading stats…' : 'Connecting…'}
      </span>
    );
    if (embedded) {
      return <div className="flex min-w-0 items-center">{loader}</div>;
    }
    return (
      <div className="flex h-11 items-center border-b border-surface-border bg-surface-card px-4">
        {loader}
      </div>
    );
  }

  /* With no rate yet (the first figures after a pause in watching) the CPU's meter
   * stays, empty, and keeps its place. */
  const pills = (
    <>
      <StatPill
        label="CPU"
        value={`${stats.cpu.allocated ?? '—'}/${stats.cpu.total} cores`}
        percent={stats.cpu.usagePercent ?? 0}
      />
      <StatPill
        label="RAM"
        value={`${formatDecimal(stats.memory.allocatedGB)}/${formatDecimal(stats.memory.totalGB)} GB`}
        percent={stats.memory.usagePercent}
      />
      <StatPill
        label="Disk"
        value={`↑${formatDecimal(stats.disk.readMBs)}  ↓${formatDecimal(stats.disk.writeMBs)} MB/s`}
      />
      <StatPill
        label="Net"
        value={`↑${formatDecimal(stats.net.txMBs)}  ↓${formatDecimal(stats.net.rxMBs)} MB/s`}
      />
      <div
        className="flex items-center gap-2 rounded-md bg-surface px-3 py-1.5 border border-surface-border"
        title={[
          counted(stats.runningVMs, 'VM', 'VMs'),
          counted(stats.runningContainers, 'container', 'containers'),
          ...(hasRunners ? [counted(stats.runningRuns, 'run', 'runs')] : []),
        ].join(' · ')}
      >
        <span className="text-[11px] font-medium uppercase tracking-wide text-text-muted whitespace-nowrap">Running</span>
        <Monitor className="h-3 w-3 shrink-0 text-text-secondary" aria-hidden />
        <span className="text-xs font-semibold text-text-primary">{stats.runningVMs ?? '—'}</span>
        <span className="text-xs font-normal text-text-muted">|</span>
        <Box className="h-3 w-3 shrink-0 text-text-secondary" aria-hidden />
        <span className="text-xs font-semibold text-text-primary">{stats.runningContainers ?? '—'}</span>
        {hasRunners && (
          <>
            <span className="text-xs font-normal text-text-muted">|</span>
            <Workflow className="h-3 w-3 shrink-0 text-text-secondary" aria-hidden />
            <span className="text-xs font-semibold text-text-primary">{stats.runningRuns ?? '—'}</span>
          </>
        )}
      </div>
    </>
  );

  if (embedded) {
    return (
      /* justify-start below lg: a centered flex container that overflows
         clips its leading pills out of scroll reach on narrow screens. */
      <div className="flex min-w-0 flex-1 items-center justify-start gap-2 overflow-x-auto lg:justify-center">
        {pills}
      </div>
    );
  }

  return (
    <div className="flex h-11 items-center gap-2 border-b border-surface-border bg-surface-card px-4 overflow-x-auto">
      {pills}
    </div>
  );
}
