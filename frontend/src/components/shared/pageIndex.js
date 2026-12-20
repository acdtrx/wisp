import { createContext, useContext, useLayoutEffect } from 'react';

/*
 * A workload page's index of its groups (docs/specs/UI.md, Workload pages): each group's
 * card adds itself while it is shown, so the index lists what the page shows, by the
 * titles it shows. WorkloadBody provides it around the groups alone.
 */
export const PageIndexContext = createContext(null);

/** A group's anchor, from its title: "Sign-in (SSO)" is "sign-in-sso". */
export function groupAnchor(title) {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/**
 * Adds the card titled `title`, whose element `ref` holds, to the page's index while it
 * is mounted. Its anchor, the card's id; none outside a page with an index.
 */
export function usePageIndexEntry(title, ref) {
  const add = useContext(PageIndexContext);
  const anchor = add && typeof title === 'string' ? groupAnchor(title) : undefined;
  useLayoutEffect(() => {
    if (!anchor) return undefined;
    return add({ anchor, title, node: ref.current });
  }, [add, anchor, title, ref]);
  return anchor;
}
