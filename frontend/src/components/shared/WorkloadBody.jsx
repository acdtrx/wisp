import { useCallback, useState } from 'react';

import { ButtonLink } from './Button.jsx';
import FiguresCard from './FiguresCard.jsx';
import FiguresRow from './FiguresRow.jsx';
import PageBody from './PageBody.jsx';
import { PageIndexContext } from './pageIndex.js';

/** Two of the page's cards in the order the page shows them. */
function inPageOrder(a, b) {
  return a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
}

/**
 * A VM's or a container's Overview under its header (docs/specs/UI.md, Workload pages):
 * its groups (`children`) in one column, and its figures, `figures(Form)` being the
 * workload's figures shown in `Form`. On a wide window the column beside the groups
 * holds the figures as a card and, under it, the index of the groups; narrower, the
 * figures are the row above the groups. The groups' cards add themselves to the index
 * (pageIndex.js), so it lists the page's groups as the page shows them.
 */
export default function WorkloadBody({ figures, children }) {
  const [entries, setEntries] = useState([]);
  const addEntry = useCallback((entry) => {
    setEntries((list) => [...list, entry].sort(inPageOrder));
    return () => setEntries((list) => list.filter((e) => e !== entry));
  }, []);
  return (
    <PageBody
      rail={(
        <>
          {figures(FiguresCard)}
          <PageIndex entries={entries} />
        </>
      )}
    >
      <div className="px-1 pb-1 xl:hidden">{figures(FiguresRow)}</div>
      <PageIndexContext value={addEntry}>{children}</PageIndexContext>
    </PageBody>
  );
}

/**
 * A plain click on an index link scrolls its group into view without a history entry,
 * so Back leaves the page in one press; a click that asks for a new tab or window is
 * the browser's own.
 */
function scrollToGroup(event, node) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  node.scrollIntoView({ block: 'start' });
}

/**
 * "On this page": a link to each group, by its title. When the column cannot hold it
 * under the figures card, the list scrolls on its own: `py-1` keeps a link's focus ring
 * inside the scrolled box, and `-mb-1` gives that room back below the list.
 */
function PageIndex({ entries }) {
  if (entries.length === 0) return null;
  return (
    <nav aria-label="On this page" className="flex min-h-0 flex-col px-4">
      <h2 className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">On this page</h2>
      <div className="mt-1.5 -mb-1 min-h-0 overflow-y-auto py-1">
        <ul className="space-y-2 border-l border-surface-border pl-3">
          {entries.map((entry) => (
            <li key={entry.anchor}>
              <ButtonLink href={`#${entry.anchor}`} variant="link" onClick={(e) => scrollToGroup(e, entry.node)}>
                {entry.title}
              </ButtonLink>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}
