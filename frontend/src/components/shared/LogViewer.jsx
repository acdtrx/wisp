import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, Download, Eraser, MapPin, Search } from 'lucide-react';

import { errorText } from '../../api/errors.js';
import { openStream } from '../../api/sse.js';
import { autoFocusField } from '../../lib/focus.js';
import { isErrorFrame } from '../../store/streamStore.js';
import { randomId } from '../../utils/randomId.js';
import ConfirmDialog from './ConfirmDialog.jsx';
import ErrorBanner from './ErrorBanner.jsx';
import IconButton, { IconLink } from './IconButton.jsx';

const CLIENT_BUFFER_HARD_LIMIT = 5000;
const CLIENT_BUFFER_TRIM_TO = 4000;

/** Clock time — used on clear/mark dividers so the user can orient in the stream. */
function nowClock() {
  return new Date().toLocaleTimeString([], { hour12: false });
}

/**
 * A log stream as a page's tab (docs/specs/UI-CONTAINER.md, Logs): its `history`, then
 * each `line` as it comes, with a filter, Clear and Mark (the viewer's own lines, the
 * log is untouched), Download and Auto-scroll. `url` is the stream (null: none, and
 * `idleText` says why); a frame `endLine` answers a text for is the stream's last, that
 * text shown as a divider (a run's end). `toolbarStart` holds what picks the log (a
 * container's run picker), `notice` what stands above the lines (its error).
 */
export default function LogViewer({ url, endLine, toolbarStart, notice, idleText, download }) {
  /** The stream: 'connecting' until its first frame, 'ready', 'dropped' while it reconnects, or 'error'. */
  const [streamState, setStreamState] = useState('connecting');
  const [streamError, setStreamError] = useState(null);
  const [entries, setEntries] = useState([]);
  const [filter, setFilter] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const logRef = useRef(null);
  /* The end's text, read when a frame comes: a page's new function each render does not reopen the stream. */
  const endLineRef = useRef(endLine);
  endLineRef.current = endLine;

  useEffect(() => {
    setEntries([]);
    setStreamState('connecting');
    setStreamError(null);
    if (!url) return undefined;
    const ended = (frame) => endLineRef.current?.(frame) ?? null;
    return openStream(
      url,
      (data) => {
        if (isErrorFrame(data)) {
          setStreamState('error');
          setStreamError(errorText(data));
          return;
        }
        setStreamState('ready');
        setStreamError(null);
        const end = ended(data);
        if (end) {
          setEntries((prev) => [...prev, { id: randomId(), kind: 'divider', text: `— ${end} —` }]);
        } else if (data.type === 'history' && Array.isArray(data.lines)) {
          setEntries(data.lines.map((text) => ({ id: randomId(), kind: 'line', text })));
        } else if (data.type === 'line' && data.line) {
          setEntries((prev) => {
            const next = [...prev, { id: randomId(), kind: 'line', text: data.line }];
            if (next.length > CLIENT_BUFFER_HARD_LIMIT) return next.slice(-CLIENT_BUFFER_TRIM_TO);
            return next;
          });
        }
      },
      {
        endsAt: (frame) => ended(frame) != null,
        onDown: (err) => {
          // An error: the stream was refused (its subject is gone, a bad query) and has ended.
          // None: the connection dropped, and openStream reconnects: a status, not an error.
          if (!err) {
            setStreamState('dropped');
            return;
          }
          setStreamState('error');
          setStreamError(errorText(err));
        },
      },
    );
  }, [url]);

  useEffect(() => {
    if (autoScroll && logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [entries, autoScroll]);

  const handleScroll = useCallback(() => {
    if (!logRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = logRef.current;
    setAutoScroll(scrollHeight - scrollTop - clientHeight < 50);
  }, []);

  const filtered = useMemo(() => {
    const f = filter.trim().toLowerCase();
    if (!f) return entries;
    return entries.filter((e) => {
      if (e.kind !== 'line') return true; // keep dividers visible while filtering
      return typeof e.text === 'string' && e.text.toLowerCase().includes(f);
    });
  }, [entries, filter]);

  const onClear = useCallback(() => {
    setEntries([{ id: randomId(), kind: 'divider', text: `— cleared ${nowClock()} —` }]);
  }, []);

  /** Mark-label dialog: null when closed, the label being typed when open. */
  const [markLabel, setMarkLabel] = useState(null);
  const onMarkConfirm = useCallback(() => {
    const trimmed = (markLabel ?? '').trim();
    const text = trimmed ? `— mark: ${trimmed} @ ${nowClock()} —` : `— mark @ ${nowClock()} —`;
    setEntries((prev) => [...prev, { id: randomId(), kind: 'divider', text }]);
    setMarkLabel(null);
  }, [markLabel]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-surface-border px-4 py-2">
        {toolbarStart}

        <div className="relative min-w-0 flex-1">
          <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted" />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter logs…"
            className="w-full rounded-md border border-surface-border bg-surface-card pl-8 pr-3 py-1.5 text-xs text-text-primary placeholder:text-text-muted outline-hidden focus:border-accent transition-colors duration-150"
          />
        </div>

        <IconButton icon={Eraser} label="Clear viewer" title="Clear viewer (does not touch log files)" size="sm" onClick={onClear} />
        <IconButton icon={MapPin} label="Insert a marker line" size="sm" onClick={() => setMarkLabel('')} />
        {/* Plain link: the session cookie goes with a same-origin navigation, as with an API call. */}
        {download && <IconLink href={download.href} download={download.name} icon={Download} label={download.label} size="sm" />}
        <IconButton
          icon={ArrowDown}
          label="Auto-scroll"
          size="sm"
          pressed={autoScroll}
          onClick={() => {
            /* A toggle: on follows the end (scrolling up turns it off, scrolling to
               the end turns it on again). */
            if (autoScroll) {
              setAutoScroll(false);
              return;
            }
            setAutoScroll(true);
            if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
          }}
        />
        <span className="text-[10px] text-text-muted">{filtered.length} lines</span>
      </div>

      <div
        ref={logRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto bg-surface-sidebar p-4 font-mono text-xs leading-5 text-text-primary"
      >
        {notice}
        {streamState === 'error' && (
          <ErrorBanner className="mb-2 font-sans" error={streamError} onDismiss={entries.length > 0 ? () => setStreamError(null) : undefined} />
        )}
        {streamState === 'dropped' && (
          <p className="mb-2 font-sans text-text-muted" role="status">The log stream was interrupted — reconnecting…</p>
        )}
        {filtered.length === 0 ? (
          <span className="text-text-muted">
            {!url
              ? idleText
              : streamState === 'connecting' ? 'Loading logs…'
                : streamState === 'error' || streamState === 'dropped' ? null
                  : 'No logs for this run.'}
          </span>
        ) : (
          filtered.map((e) => (
            e.kind === 'divider' ? (
              <div key={e.id} className="my-1 select-none text-center text-[10px] uppercase tracking-wider text-text-muted">
                {e.text}
              </div>
            ) : (
              <div key={e.id} className="whitespace-pre-wrap break-all hover:bg-surface-card/50">
                {e.text}
              </div>
            )
          ))
        )}
      </div>
      <ConfirmDialog
        open={markLabel !== null}
        title="Insert marker line"
        confirmLabel="Insert"
        variant="primary"
        onConfirm={onMarkConfirm}
        onCancel={() => setMarkLabel(null)}
      >
        <form onSubmit={(e) => { e.preventDefault(); onMarkConfirm(); }}>
          <label htmlFor="log-mark-label" className="mb-1 block text-xs text-text-muted">
            Label (optional)
          </label>
          <input
            id="log-mark-label"
            type="text"
            value={markLabel ?? ''}
            onChange={(e) => setMarkLabel(e.target.value)}
            className="input-field w-full"
            ref={autoFocusField}
          />
        </form>
      </ConfirmDialog>
    </div>
  );
}
