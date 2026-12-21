import { useEffect, useState } from 'react';

/** The time now, a second at a time while `ticking`: a length that grows while it is watched. */
export function useNow(ticking) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [ticking]);
  return now;
}
