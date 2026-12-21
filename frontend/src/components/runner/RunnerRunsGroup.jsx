import { useNavigate } from 'react-router-dom';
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
 * error).
 */
export default function RunnerRunsGroup({ config, act }) {
  const navigate = useNavigate();
  const runs = config.runs ?? [];
  const now = useNow(runs.some(runIsOn));
  const open = (run) => navigate(runPath(config.name, run.name));
  return (
    <Card title="Runs">
      <DataTableScroll>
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
                  <a
                    href={runPath(config.name, run.name)}
                    onClick={(e) => { e.preventDefault(); e.stopPropagation(); open(run); }}
                    className="font-mono text-[13px] font-medium text-text-primary hoverable:hover:underline"
                  >
                    {run.name}
                  </a>
                  {run.label && <div className="max-w-56 truncate text-[11px] text-text-muted" title={run.label}>{run.label}</div>}
                </DataTableTd>
                <DataTableTd className={`whitespace-nowrap ${RUN_TONE_CLASS[runStateTone(run)]}`}>{runStateText(run)}</DataTableTd>
                <DataTableTd className="whitespace-nowrap" title={run.startedAt}>{formatRelativeTime(run.startedAt)}</DataTableTd>
                <DataTableTd className="whitespace-nowrap tabular-nums">{runLength(run, now) ?? '—'}</DataTableTd>
                <DataTableTd className="whitespace-nowrap font-mono text-[13px]">{runIsOn(run) && run.ip ? formatLanIpHost(run.ip) : '—'}</DataTableTd>
                <DataTableTd align="right" onClick={(e) => e.stopPropagation()}>
                  <DataTableRowActions forceVisible={act.isBusy(`stop:${run.name}`)}>
                    {runIsOn(run) && (
                      <IconButton
                        icon={Square}
                        size="sm"
                        variant="danger"
                        label={run.stopRequestedAt ? `Stopping ${run.name}` : `Stop ${run.name}`}
                        busy={act.isBusy(`stop:${run.name}`) || !!run.stopRequestedAt}
                        onClick={() => act.run(() => stopRun(config.name, run.name), {
                          key: `stop:${run.name}`, about: `Couldn't stop ${run.name}`,
                        })}
                      />
                    )}
                    {!runIsOn(run) && run.hasOutput && <DownloadOutputLink run={{ ...run, runner: config.name }} size="sm" />}
                  </DataTableRowActions>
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
