/**
 * A page's content under its header: the one set of gutters every page's cards stack
 * in (docs/FRONTEND-RULES.md, Cards). `narrow` holds the content to a centred column
 * (the create forms); `rail` is that column with a second one beside it on a wide window
 * (the workload pages, docs/specs/UI.md, Workload pages), the two centred together, the
 * rail held in place while the column scrolls, and the column alone narrower. `scrolls`
 * is false where the page scrolls as a whole, its header with it.
 */
export default function PageBody({ narrow = false, rail, scrolls = true, children }) {
  return (
    /* A scroller may shrink below its content (`min-h-0`); a body inside its page's
     * own scroller keeps its full height, so its bottom gutter stays below the last card. */
    <div className={`flex-1 px-3 py-4 sm:px-4 lg:px-6 lg:py-5${scrolls ? ' min-h-0 overflow-y-auto' : ''}`}>
      {rail ? (
        /* 48rem of groups, 1.5rem of gap, 18rem of rail. A sticky box's `top` counts
         * from inside the scroller's padding, so `top-0` holds the rail where it starts. */
        <div className="mx-auto flex max-w-3xl items-start gap-6 xl:max-w-[67.5rem]">
          <div className="min-w-0 flex-1 space-y-3">{children}</div>
          <aside className="sticky top-0 hidden w-72 shrink-0 space-y-5 xl:block">{rail}</aside>
        </div>
      ) : (
        <div className={`space-y-3${narrow ? ' mx-auto max-w-3xl' : ''}`}>{children}</div>
      )}
    </div>
  );
}
