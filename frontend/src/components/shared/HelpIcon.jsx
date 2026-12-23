import { useCallback, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HelpCircle } from 'lucide-react';

import { usePopover } from '../../lib/popover.js';
import IconButton from './IconButton.jsx';

/**
 * A help text behind an icon: hovering shows it as the button's `title`, and a tap, a
 * click or the keyboard opens it in a popover, since a touch device never shows a title.
 */
export default function HelpIcon({ text, className = '' }) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef(null);
  const popRef = useRef(null);
  const textId = useId();
  const close = useCallback(() => setOpen(false), []);
  const popStyle = usePopover(open, { anchorRef, popRef, onClose: close, align: 'start' });

  return (
    <>
      <IconButton
        ref={anchorRef}
        icon={HelpCircle}
        label="Help"
        title={text}
        size="sm"
        className={className}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      />
      {open && createPortal(
        <div
          ref={popRef}
          role="dialog"
          aria-label="Help"
          aria-describedby={textId}
          tabIndex={-1}
          style={popStyle}
          className="z-[60] w-max max-w-[min(100vw-1rem,20rem)] overflow-y-auto rounded-lg border border-surface-border bg-surface-card px-3 py-2 text-xs leading-relaxed text-text-secondary shadow-popover outline-hidden"
        >
          <p id={textId}>{text}</p>
        </div>,
        document.body,
      )}
    </>
  );
}
