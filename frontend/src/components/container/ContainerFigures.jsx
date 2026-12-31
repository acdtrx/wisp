import { liveData } from '../../store/streamStore.js';
import { useContainerStatsStore } from '../../store/containerStore.js';
import ErrorBanner from '../shared/ErrorBanner.jsx';
import UsageFigures from '../shared/UsageFigures.jsx';

/**
 * The container's figures, shown in `Form` (the row or the card, docs/specs/UI.md,
 * Workload pages). The address and local name come from the stats stream alone: both are
 * assigned after the start, so the config read when the page opened has neither.
 */
export default function ContainerFigures({ state, Form }) {
  const stats = useContainerStatsStore(liveData);
  const error = useContainerStatsStore((s) => s.error);
  if (error) return <ErrorBanner error={error} prefix="Figures unavailable" />;
  if (state === 'paused') return <Form stoppedText="Paused" />;
  if (state === 'stopped') return <Form stoppedText="Stopped" />;
  if (state !== 'running') return <Form stoppedText={`State: ${state ?? 'unknown'}`} />;
  if (!stats) return <Form />;
  return <UsageFigures address={stats.ip} localName={stats.mdnsHostname} stats={stats} Form={Form} />;
}
