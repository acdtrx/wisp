import { formatDecimal, formatLanIpHost, formatMemory, formatMemoryOf, formatUptimeMs } from '../../utils/formatters.js';
import { PERCENT_SLOT } from './FiguresRow.jsx';

/** What formatMemoryOf usually writes at its widest: a limit set in MB ("255 / 256 MB"). A limit in GB writes wider ("512 MB / 2 GB") and grows the slot. */
const MEMORY_SLOT = '999 / 999 MB';

/**
 * The figures of something that runs in a container, a container or a run, shown in
 * `Form` (the row or the card, docs/specs/UI.md, Workload pages): its `address` and
 * `localName`, each left out while it has none, then from `stats` (its stats stream's
 * last frame, or null before one) its uptime, CPU and memory, a meter beside memory
 * only when it has a limit. The caller decides by its state whether these are shown.
 */
export default function UsageFigures({ address, localName, stats, Form }) {
  const cpu = stats?.cpuPercent ?? null;
  const used = stats?.memoryUsageMiB ?? null;
  const limit = stats?.memoryLimitMiB || null;
  const uptime = stats ? formatUptimeMs(stats.uptime) : '—';
  return (
    <Form
      identity={[
        { label: 'Address', value: address ? formatLanIpHost(address) : null, mono: true, copy: true },
        { label: 'Local name', value: localName || null },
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
