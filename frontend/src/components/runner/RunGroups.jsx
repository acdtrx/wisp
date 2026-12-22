import { Download } from 'lucide-react';

import { runOutputUrl } from '../../api/runners.js';
import { errorText } from '../../api/errors.js';
import { formatCommandLine } from '../../utils/commandLine.js';
import { formatBytes, formatLanIpHost, formatMemory, formatRelativeTime } from '../../utils/formatters.js';
import Card from '../shared/Card.jsx';
import GroupItem from '../shared/GroupItem.jsx';
import { IconLink } from '../shared/IconButton.jsx';
import ValueRows from '../shared/ValueRows.jsx';
import { RUN_TONE_CLASS, runIsOn, runLength, runStateText, runStateTone } from './runText.js';

/*
 * A run's groups (docs/specs/UI-RUNNER.md, A run's page). None has an Edit: nothing of
 * a run changes after its start. Each takes the run's record, `run`.
 */

const when = (iso) => (iso ? `${new Date(iso).toLocaleString()} (${formatRelativeTime(iso)})` : null);

/** Whether the run kept a folder: the output it has once it ended. */
export const runHasOutput = (run) => (run.folders ?? []).some((f) => f.keep === true);

/** The run's output, as a download named `<runner>-<run>.tar.gz` by the server. */
export function DownloadOutputLink({ run, size = 'md', variant = 'plain' }) {
  return (
    <IconLink
      href={runOutputUrl(run.runner, run.name)}
      download
      icon={Download}
      label="Download output"
      size={size}
      variant={variant}
    />
  );
}

/** State, outcome and exit code; when it started and ended, how long it lasted; the label; a failed start's error. */
export function RunRunGroup({ run, now }) {
  return (
    <Card title="Run">
      <ValueRows
        rows={[
          { label: 'State', value: <span className={RUN_TONE_CLASS[runStateTone(run)]}>{runStateText(run)}</span> },
          { label: 'Exit code', value: run.exitCode == null ? null : String(run.exitCode), mono: true },
          { label: 'Label', value: run.label },
          { label: 'Started', value: when(run.startedAt) },
          { label: 'Stop asked', value: runIsOn(run) ? when(run.stopRequestedAt) : null },
          { label: 'Ended', value: when(run.endedAt) },
          { label: runIsOn(run) ? 'On for' : 'Lasted', value: runLength(run, now) },
        ]}
      />
      {run.outcome === 'failed' && run.error && (
        <p className="mt-2 rounded-md bg-status-stopped-soft px-3 py-2 text-sm text-status-stopped" role="alert">
          {errorText(run.error)}
        </p>
      )}
    </Card>
  );
}

/** What the run used, read when it ended; left out when Wisp did not see the end. */
export function RunUsageGroup({ run }) {
  if (runIsOn(run) || !run.usage) return null;
  const { cpuSeconds, memoryPeakBytes, oomKills } = run.usage;
  return (
    <Card title="Usage">
      <ValueRows
        rows={[
          { label: 'CPU time', value: `${cpuSeconds.toFixed(2)} s` },
          { label: 'Most memory', value: formatBytes(memoryPeakBytes) },
          {
            label: 'Killed for memory',
            value: <span className={oomKills > 0 ? 'text-status-stopped' : undefined}>{oomKills === 0 ? 'None' : `${oomKills} ${oomKills === 1 ? 'process' : 'processes'}`}</span>,
          },
        ]}
      />
    </Card>
  );
}

/** Each folder and what became of it; the output, and when it was last fetched. */
export function RunFoldersGroup({ run }) {
  const folders = run.folders ?? [];
  const ended = !runIsOn(run);
  const status = (f) => {
    if (f.keep) return 'Kept';
    return ended ? 'Deleted' : 'Not kept';
  };
  return (
    <Card title="Folders" actions={ended && runHasOutput(run) ? <DownloadOutputLink run={run} /> : null}>
      {folders.length === 0 ? (
        <p className="py-1 text-sm text-text-muted">None.</p>
      ) : (
        <div>
          {folders.map((f) => <GroupItem key={f.name} title={f.name} detail={`${f.containerPath} · ${status(f)}`} />)}
        </div>
      )}
      {runHasOutput(run) && (
        <div className="mt-1.5 border-t border-surface-border pt-1.5">
          <ValueRows
            rows={[{
              label: 'Output fetched',
              value: ended
                ? (run.outputFetchedAt ? when(run.outputFetchedAt) : 'Never')
                : 'Once the run has ended',
            }]}
          />
        </div>
      )}
    </Card>
  );
}

/** The image and its digest, the command, the limits, the start's variables and its input's parts, in the order sent. */
export function RunStartedFromGroup({ run }) {
  const command = Array.isArray(run.command) && run.command.length > 0 ? formatCommandLine(run.command.map(String)) : null;
  const env = Object.entries(run.env ?? {});
  return (
    <Card title="Started from">
      <ValueRows
        rows={[
          { label: 'Image', value: run.image, mono: true },
          { label: 'Digest', value: run.imageDigest ?? '—', mono: run.imageDigest != null },
          { label: 'Command', value: command ?? 'The image’s own', mono: command != null },
          { label: 'CPU limit', value: run.cpuLimit == null ? 'None' : `${run.cpuLimit} ${Number(run.cpuLimit) === 1 ? 'core' : 'cores'}` },
          { label: 'Memory limit', value: run.memoryLimitMiB == null ? 'None' : formatMemory(run.memoryLimitMiB) },
          { label: 'Stop waits', value: run.stopGraceSeconds == null ? null : `${run.stopGraceSeconds} s` },
          {
            label: 'Variables',
            value: env.length === 0 ? 'None' : (
              <span className="block space-y-0.5">
                {env.map(([k, v]) => <span key={k} className="block font-mono text-[13px]">{k}={v}</span>)}
              </span>
            ),
          },
          {
            label: 'Input',
            value: run.input.length === 0 ? 'None' : (
              <span className="block space-y-0.5">
                {run.input.map((part, i) => (
                  <span key={i} className="block"><span className="font-mono text-[13px]">{part.name}</span> · {formatBytes(part.sizeBytes)}</span>
                ))}
              </span>
            ),
          },
        ]}
      />
    </Card>
  );
}

/** The run's addresses, kept after its end as what it had, its MAC, bridge and LAN name. */
export function RunNetworkGroup({ run }) {
  const net = run.network ?? {};
  return (
    <Card title="Network">
      <ValueRows
        rows={[
          { label: 'Address', value: net.ip ? formatLanIpHost(net.ip) : '—', mono: !!net.ip },
          { label: 'IPv6', value: net.ip6 ? formatLanIpHost(net.ip6) : null, mono: true },
          { label: 'MAC address', value: net.mac || '—', mono: !!net.mac },
          { label: 'Bridge', value: net.interface || '—' },
          { label: 'Name on the LAN', value: run.mdnsHostname || '—' },
        ]}
      />
    </Card>
  );
}
