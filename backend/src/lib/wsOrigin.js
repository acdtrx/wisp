/**
 * Whether a WebSocket upgrade's Origin may connect (docs/specs/CONSOLE.md, Who
 * may connect): its host equals the request's Host, or WISP_ALLOWED_WS_ORIGINS
 * (comma-separated) lists it, or it is the Vite dev server in development.
 */
const DEV_ORIGINS = new Set(['http://localhost:5173']);

function getExtraAllowedOrigins() {
  const raw = process.env.WISP_ALLOWED_WS_ORIGINS;
  if (!raw) return null;
  const set = new Set();
  for (const entry of raw.split(',')) {
    const trimmed = entry.trim();
    if (trimmed) set.add(trimmed);
  }
  return set.size > 0 ? set : null;
}

export function isAllowedWsOrigin(req) {
  const origin = req.headers?.origin;
  if (!origin) return false;

  if (process.env.NODE_ENV === 'development' && DEV_ORIGINS.has(origin)) return true;

  const extras = getExtraAllowedOrigins();
  if (extras && extras.has(origin)) return true;

  // Same-origin: parse the Origin URL and compare its host to the Host header.
  const host = req.headers?.host;
  if (!host) return false;
  let parsedHost;
  try {
    parsedHost = new URL(origin).host;
  } catch {
    return false; // an Origin that is no URL is not this origin
  }
  return parsedHost === host;
}
