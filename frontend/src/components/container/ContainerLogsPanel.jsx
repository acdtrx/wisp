import { useCallback, useEffect, useMemo, useState } from 'react';
import { Circle, RefreshCw } from 'lucide-react';

import { RECORD } from '../../store/records.js';
import { useRecord } from '../../hooks/useRecord.js';
import IconButton from '../shared/IconButton.jsx';
import LogViewer from '../shared/LogViewer.jsx';
import RecordError from '../shared/RecordError.jsx';

const NO_RUNS = [];

/** Format `YYYY-MM-DDTHH-MM-SS-mmmZ` → `HH:MM:SS` (local time). */
function formatRunTime(startedAt) {
  if (!startedAt) return '—';
  const d = new Date(startedAt);
  if (Number.isNaN(d.getTime())) return startedAt;
  return d.toLocaleString([], {
    month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}

function formatDuration(startedAt, endedAt) {
  if (!startedAt) return '';
  const start = new Date(startedAt).getTime();
  const end = endedAt ? new Date(endedAt).getTime() : Date.now();
  const ms = Math.max(0, end - start);
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function runLabel(run) {
  if (!run) return '';
  const when = formatRunTime(run.startedAt);
  const dur = formatDuration(run.startedAt, run.endedAt);
  if (!run.endedAt) return `${when} · running (${dur})`;
  const code = typeof run.exitCode === 'number' ? ` · exit ${run.exitCode}` : '';
  return `${when} · ${dur}${code}`;
}

/**
 * A container's Logs tab (docs/specs/UI-CONTAINER.md, Logs): the log viewer over the
 * run picked, the newest by default and followed to the next run while it is picked.
 */
export default function ContainerLogsPanel({ containerName }) {
  /* The runs are a record: read again when the container's state changes (a run
   * starts or ends with it), and on Refresh. */
  const runsRecord = useRecord(RECORD.CONTAINER_RUNS, containerName);
  const runs = runsRecord.data?.runs ?? NO_RUNS;
  /* Refresh joins a read on its way, and spins while one is. */
  const runsLoading = runsRecord.reading;
  const refetchRuns = runsRecord.reload;
  const [selectedRunId, setSelectedRunId] = useState(null);
  /** True while the user is on the newest run — follow new runs automatically on next start. */
  const [followLatest, setFollowLatest] = useState(true);

  // Pick the newest run when the list updates, provided the user hasn't pinned an older one.
  useEffect(() => {
    if (!runs.length) {
      setSelectedRunId(null);
      return;
    }
    if (followLatest) {
      setSelectedRunId(runs[0].runId);
    } else if (!runs.some((r) => r.runId === selectedRunId)) {
      // Previously-selected run was pruned out of retention — snap to latest.
      setSelectedRunId(runs[0].runId);
      setFollowLatest(true);
    }
  }, [runs, followLatest, selectedRunId]);

  const selectedRun = useMemo(
    () => runs.find((r) => r.runId === selectedRunId) || null,
    [runs, selectedRunId],
  );

  const onPickRun = useCallback((e) => {
    const runId = e.target.value;
    setSelectedRunId(runId);
    setFollowLatest(runs.length > 0 && runId === runs[0].runId);
  }, [runs]);

  const base = `/api/containers/${encodeURIComponent(containerName)}`;
  const url = selectedRunId ? `${base}/logs?runId=${encodeURIComponent(selectedRunId)}` : null;
  const download = selectedRunId
    ? { href: `${base}/runs/${encodeURIComponent(selectedRunId)}/log`, name: `${containerName}-${selectedRunId}.log`, label: "Download this run's log" }
    : null;

  const picker = (
    <div className="flex min-w-0 items-center gap-1.5">
      {selectedRun && (
        <Circle
          size={8}
          aria-hidden
          className={
            !selectedRun.endedAt
              ? 'fill-status-running text-status-running'
              : (typeof selectedRun.exitCode === 'number' && selectedRun.exitCode !== 0)
                ? 'fill-status-stopped text-status-stopped'
                : 'fill-text-muted text-text-muted'
          }
        />
      )}
      <select
        value={selectedRunId || ''}
        onChange={onPickRun}
        disabled={runs.length === 0}
        title="Select a run"
        className="max-w-88 truncate rounded-md border border-surface-border bg-surface-card px-2 py-1.5 text-xs text-text-primary outline-hidden focus:border-accent transition-colors duration-150 disabled:opacity-50"
      >
        {runs.length === 0 && (
          <option value="">{runsRecord.error ? 'Runs unavailable' : runsLoading ? 'Loading runs…' : 'No runs yet'}</option>
        )}
        {runs.map((r) => (
          <option key={r.runId} value={r.runId}>{runLabel(r)}</option>
        ))}
      </select>
      <IconButton icon={RefreshCw} label="Refresh run list" size="sm" busy={runsLoading} onClick={refetchRuns} />
    </div>
  );

  return (
    <LogViewer
      url={url}
      toolbarStart={picker}
      notice={<RecordError record={runsRecord} what="runs" className="mb-2 font-sans" />}
      idleText={runsRecord.error ? null : runsLoading ? 'Loading runs…' : 'No logs available.'}
      download={download}
    />
  );
}
