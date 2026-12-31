import Card from './Card.jsx';
import CopyButton from './CopyButton.jsx';
import { cardLines } from './figures.js';

/**
 * A running workload's figures as a card, "Right now", for the column beside the groups
 * on a wide window (docs/specs/UI.md, Workload pages): FiguresRow's items, as the lines
 * `cardLines` gives. Every value ends at the right edge on a line of its own, so a change
 * of digits moves nothing else. Not running, the card is `stoppedText`.
 */
export default function FiguresCard({ identity = [], live = [], stoppedText }) {
  const lines = cardLines({ identity, live });
  return (
    <Card title="Right now">
      {stoppedText ? (
        <p className="text-sm text-text-muted">{stoppedText}</p>
      ) : (
        <>
          {lines.identity.length > 0 && (
            <dl className="space-y-1">
              {lines.identity.map((item) => (
                <div key={item.label} className="flex min-h-7 items-center gap-3">
                  <dt className="shrink-0 text-xs text-text-muted">{item.label}</dt>
                  <dd className="flex min-w-0 flex-1 items-center justify-end gap-1">
                    {item.copy && <CopyButton text={item.value} label={`Copy the ${item.label.toLowerCase()}`} />}
                    <span
                      title={item.value}
                      className={`min-w-0 truncate tabular-nums ${item.mono
                        ? 'font-mono text-[13px] font-semibold text-text-primary'
                        : 'text-[13.5px] text-text-secondary'}`}
                    >
                      {item.value}
                    </span>
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {lines.live.length > 0 && (
            <dl className={`space-y-3${lines.identity.length > 0 ? ' mt-3 border-t border-surface-border pt-3' : ''}`}>
              {lines.live.map((f) => (
                /* The label and the value share one grid cell, the value at its right
                 * edge with the meter under it, so dt and dd stay the pair a list needs. */
                <div key={f.label} className="grid items-baseline">
                  <dt className="col-start-1 row-start-1 justify-self-start text-xs text-text-muted">
                    {f.label}
                    {f.unit && <span aria-hidden className="ml-1.5 text-[11px]">{f.unit}</span>}
                  </dt>
                  <dd className="col-start-1 row-start-1 whitespace-nowrap text-right text-sm font-semibold tabular-nums text-text-primary">
                    {f.value}
                    {f.meter != null && (
                      <span aria-hidden className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-surface-border">
                        <span className="block h-full rounded-full bg-accent" style={{ width: `${f.meter}%` }} />
                      </span>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </>
      )}
    </Card>
  );
}
