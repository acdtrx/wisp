import FiguresCard from './FiguresCard.jsx';
import FiguresRow from './FiguresRow.jsx';
import PageBody from './PageBody.jsx';

/**
 * A VM's or a container's Overview under its header (docs/specs/UI.md, Workload pages):
 * its groups (`children`) in one column, and its figures, `figures(Form)` being the
 * workload's figures shown in `Form`: the card in the column beside the groups on a wide
 * window, the row above the groups narrower.
 */
export default function WorkloadBody({ figures, children }) {
  return (
    <PageBody rail={figures(FiguresCard)}>
      <div className="px-1 pb-1 xl:hidden">{figures(FiguresRow)}</div>
      {children}
    </PageBody>
  );
}
