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

/** "On this page": a link to each group, by its title. */
function PageIndex({ entries }) {
  if (entries.length === 0) return null;
  return (
    <nav aria-label="On this page" className="px-4">
      <h2 className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">On this page</h2>
      <ul className="mt-2.5 space-y-2 border-l border-surface-border pl-3">
        {entries.map((entry) => (
          <li key={entry.anchor}>
            <ButtonLink href={`#${entry.anchor}`} variant="link">{entry.title}</ButtonLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
