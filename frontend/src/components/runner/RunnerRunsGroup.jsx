import { Link, useNavigate } from 'react-router-dom';
import { Square } from 'lucide-react';

import { stopRun } from '../../api/runners.js';
import { useNow } from '../../hooks/useNow.js';
import { formatLanIpHost, formatRelativeTime } from '../../utils/formatters.js';
import Card from '../shared/Card.jsx';
import {
  DataTable, DataTableRowActions, DataTableScroll, DataTableTd, DataTableTh, dataTableEmptyCellClass, dataTableHeadRowClass,
  dataTableInteractiveRowClass,
} from '../shared/DataTableChrome.jsx';
import IconButton from '../shared/IconButton.jsx';
import { DownloadOutputLink } from './RunGroups.jsx';
import { RUN_TONE_CLASS, runIsOn, runLength, runStateText, runStateTone } from './runText.js';

const runPath = (runner, run) => `/runner/${encodeURIComponent(runner)}/run/${encodeURIComponent(run)}`;

/**
 * Every run the runner holds, newest first (UI-RUNNER.md, Runs): its name and label,
 * its state or outcome, when it started, how long it lasted and its address while it is
 * on. A row opens the run's page; its icons are Stop for a run that is on, Download
 * output for an ended run with a kept folder (`act`, the page's command, holds a stop's
 * error). While a job holds the runner (`busy`, naming it) a stop is off. On a phone
 * the table is a list: each run's name, label and state on one line, its start and
 * length under it.
 */
export default function RunnerRunsGroup({ config, busy, act }) {
  const navigate = useNavigate();
  const runs = config.runs ?? [];
  const now = useNow(runs.some(runIsOn));
  const open = (run) => navigate(runPath(config.name, run.name));
  const actions = (run) => (
    <>
      {runIsOn(run) && (
        <IconButton
          icon={Square}
          size="sm"
          variant="danger"
          label={run.stopRequestedAt ? `Stopping ${run.name}` : `Stop ${run.name}`}
          reason={busy ?? undefined}
          busy={act.isBusy(`stop:${run.name}`) || !!run.stopRequestedAt}
          onClick={() => act.run(() => stopRun(config.name, run.name), {
            key: `stop:${run.name}`, about: `Couldn't stop ${run.name}`,
          })}
        />
      )}
      {!runIsOn(run) && run.hasOutput && <DownloadOutputLink run={{ ...run, runner: config.name }} size="sm" />}
    </>
  );
  return (
    <Card title="Runs">
      <ul className="-mx-4 sm:hidden">
        {runs.length === 0 && <li className="px-4 py-3 text-sm text-text-muted">No run yet. Run starts one.</li>}
        {runs.map((run) => (
          <li key={run.name} className="flex items-center gap-2 border-b border-surface-border/60 px-4 py-2 last:border-0">
            <Link to={runPath(config.name, run.name)} className="min-w-0 flex-1">
              <span className="flex min-w-0 items-baseline gap-2">
                <span className="shrink-0 font-mono text-[13px] font-medium text-text-primary">{run.name}</span>
                {run.label && <span className="min-w-0 truncate text-xs text-text-muted">{run.label}</span>}
                <span className={`ml-auto shrink-0 text-xs ${RUN_TONE_CLASS[runStateTone(run)]}`}>{runStateText(run)}</span>
              </span>
              <span className="block text-[11px] text-text-muted">
                {formatRelativeTime(run.startedAt)} · {runLength(run, now) ?? '—'}
              </span>
            </Link>
            <div className="flex shrink-0 items-center gap-1">{actions(run)}</div>
          </li>
        ))}
      </ul>
      <DataTableScroll className="hidden sm:block">
        <DataTable>
          <thead>
            <tr className={dataTableHeadRowClass}>
              <DataTableTh>Run</DataTableTh>
              <DataTableTh>State</DataTableTh>
              <DataTableTh>Started</DataTableTh>
              <DataTableTh>Lasted</DataTableTh>
              <DataTableTh>Address</DataTableTh>
              <DataTableTh><span className="sr-only">Actions</span></DataTableTh>
            </tr>
          </thead>
          <tbody>
            {runs.length === 0 && (
              <tr><td colSpan={6} className={`${dataTableEmptyCellClass} text-text-muted`}>No run yet. Run starts one.</td></tr>
            )}
            {runs.map((run) => (
              <tr
                key={run.name}
                className={`${dataTableInteractiveRowClass} cursor-pointer`}
                onClick={() => open(run)}
              >
                <DataTableTd>
                  {/* A link like any: a modified click opens a new tab, and the row's own click stays out of it. */}
                  <Link
                    to={runPath(config.name, run.name)}
                    onClick={(e) => e.stopPropagation()}
                    className="font-mono text-[13px] font-medium text-text-primary hoverable:hover:underline"
                  >
                    {run.name}
                  </Link>
                  {run.label && <div className="max-w-56 truncate text-[11px] text-text-muted" title={run.label}>{run.label}</div>}
                </DataTableTd>
                <DataTableTd className={`whitespace-nowrap ${RUN_TONE_CLASS[runStateTone(run)]}`}>{runStateText(run)}</DataTableTd>
                <DataTableTd className="whitespace-nowrap" title={run.startedAt}>{formatRelativeTime(run.startedAt)}</DataTableTd>
                <DataTableTd className="whitespace-nowrap tabular-nums">{runLength(run, now) ?? '—'}</DataTableTd>
                <DataTableTd className="whitespace-nowrap font-mono text-[13px]">{runIsOn(run) && run.ip ? formatLanIpHost(run.ip) : '—'}</DataTableTd>
                <DataTableTd align="right" onClick={(e) => e.stopPropagation()}>
                  <DataTableRowActions forceVisible={act.isBusy(`stop:${run.name}`)}>{actions(run)}</DataTableRowActions>
                </DataTableTd>
              </tr>
            ))}
          </tbody>
        </DataTable>
      </DataTableScroll>
      <p className="mt-2 text-[11px] text-text-muted">
        The last {config.keepRuns} ended {config.keepRuns === 1 ? 'run is' : 'runs are'} kept, with their logs and output.
      </p>
    </Card>
  );
}
