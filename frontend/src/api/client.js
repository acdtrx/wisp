import { ApiError, CLIENT_CODES, errorFromBody, errorText, isSessionLost } from './errors.js';

// Cookie-based session — its token lives in an HttpOnly cookie (`wisp_session`)
// the backend sets on /api/auth/login. JS never reads or stores it. The
// non-HttpOnly `wisp_csrf` cookie holds the per-session CSRF token; we read
// it here and echo it as `X-CSRF-Token` on state-changing requests
// (double-submit). On a lost session (AUTH_REQUIRED / AUTH_INVALID) we
// redirect to /login. Multi-tab sync is done via a localStorage `wisp_logout`
// flag `broadcastLogout` writes.
const CSRF_COOKIE = 'wisp_csrf';
const CSRF_HEADER = 'X-CSRF-Token';
const LOGOUT_SIGNAL_KEY = 'wisp_logout';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function readCsrfToken() {
  if (typeof document === 'undefined') return null;
  for (const part of document.cookie.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const name = part.slice(0, eq).trim();
    if (name !== CSRF_COOKIE) continue;
    const raw = part.slice(eq + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw; // a malformed escape is sent as it is: the server refuses a token that does not match
    }
  }
  return null;
}

export function isAuthenticated() {
  return readCsrfToken() !== null;
}

/** Shown wherever a request never reached the server. Wisp is usually only
 *  reachable over a VPN, so that is the first thing worth checking. */
export const NETWORK_ERROR_MESSAGE = 'Can’t reach Wisp. Check your VPN or network connection.';

/**
 * True when the request never reached the server — DNS failure, connection
 * refused, connection timed out, VPN down. `fetch()` rejects with a `TypeError`
 * in exactly those cases; every error `api()` raises from an HTTP response
 * carries a numeric `status` instead.
 */
export function isNetworkError(err) {
  return err instanceof TypeError;
}

/**
 * Where a deliberate sign-out lands. The `?sso=signedout` marker stops the
 * login page from auto-redirecting to the SSO provider — with a live provider
 * session that redirect would sign the user straight back in.
 */
const SIGNED_OUT_LOGIN_PATH = '/login?sso=signedout';

/**
 * Tell the other tabs the session is gone. `reason` is `'signedout'` for a
 * deliberate sign-out (other tabs land on SIGNED_OUT_LOGIN_PATH, no SSO
 * auto-redirect) or `'expired'` for a 401 (plain /login, which may SSO back in).
 */
function broadcastLogout(reason) {
  try {
    if (typeof window !== 'undefined') {
      localStorage.setItem(LOGOUT_SIGNAL_KEY, `${reason}:${Date.now()}`);
    }
  } catch {
    /* ignore — multi-tab logout is best-effort */
  }
}

/**
 * A deliberate sign-out, this tab's or another's, is taking this page to
 * SIGNED_OUT_LOGIN_PATH. Until it is gone, what it has open or in flight is
 * refused as a lost session, which must not take any tab elsewhere.
 */
let signedOut = false;

/** A deliberate sign-out begins: before its request, as the server ends the session before it answers. */
export function beginSignOut() {
  signedOut = true;
  broadcastLogout('signedout');
}

/**
 * Leave for the login page after a deliberate sign-out; `notice` is what it says
 * in place of "You are signed out.". A page load, not a route change: it closes
 * every stream, request and console of this page, and forgets all it holds.
 */
export function leaveSignedOut(notice = null) {
  leaveLoginNotice(notice);
  window.location.replace(SIGNED_OUT_LOGIN_PATH);
}

// Multi-tab logout: when one tab calls broadcastLogout the other tabs see
// the storage event and bounce to the login page. Without this, an authed tab
// would keep using its (already-cleared) session cookie until the next 401.
// A tab already on the login page stays put — re-navigating it could undo a
// sign-out's no-auto-SSO marker.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== LOGOUT_SIGNAL_KEY || !e.newValue) return;
    if (signedOut || window.location.pathname === '/login') return;
    if (e.newValue.startsWith('signedout:')) {
      signedOut = true;
      leaveSignedOut();
    } else {
      window.location.href = '/login';
    }
  });
  // Back to this page out of the back-forward cache: its session is a lost one like any other.
  window.addEventListener('pageshow', (e) => { if (e.persisted) signedOut = false; });
}

/**
 * Default deadline for one REST call, over the request and
 * reading its body. An operation that can outlast a short request is a server
 * job: its route answers with the job id at once and the result arrives over
 * the job's stream. Pass `timeoutMs` for a call that needs another bound.
 */
export const API_TIMEOUT_MS = 45_000;

/** `signals` combined: aborts with the first one's reason (AbortSignal.any where available). */
export function anySignal(signals) {
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(signals);
  const controller = new AbortController();
  for (const s of signals) {
    if (s.aborted) {
      controller.abort(s.reason);
      break;
    }
    s.addEventListener('abort', () => controller.abort(s.reason), { once: true });
  }
  return controller.signal;
}

/** The error for a call that hit its own deadline (not the caller's abort). */
function timeoutError(timeoutMs) {
  return new ApiError({ code: CLIENT_CODES.TIMEOUT, detail: `Wisp did not answer within ${Math.round(timeoutMs / 1000)} s` });
}

/** Where the login page finds what to say about why the user is there (this tab only). */
export const LOGIN_NOTICE_KEY = 'wisp_login_notice';

function leaveLoginNotice(text) {
  try {
    if (text === null) sessionStorage.removeItem(LOGIN_NOTICE_KEY);
    else sessionStorage.setItem(LOGIN_NOTICE_KEY, text);
  } catch {
    /* no storage: the login page shows no reason */
  }
}

/**
 * The session is gone (`err` is the lost-session error): tell the other tabs,
 * leave the login page the error's text, and go there. A page that is signing
 * out is on its way already.
 */
export function leaveForLogin(err) {
  if (signedOut) return;
  leaveLoginNotice(errorText(err));
  broadcastLogout('expired');
  window.location.href = '/login';
}

export async function api(path, options = {}) {
  const { timeoutMs = API_TIMEOUT_MS, signal: callerSignal, ...fetchOptions } = options;
  const method = (fetchOptions.method || 'GET').toUpperCase();
  const headers = { ...fetchOptions.headers };

  if (STATE_CHANGING_METHODS.has(method)) {
    const csrf = readCsrfToken();
    if (csrf) headers[CSRF_HEADER] = csrf;
  }

  if (fetchOptions.body && typeof fetchOptions.body === 'object' && !(fetchOptions.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    fetchOptions.body = JSON.stringify(fetchOptions.body);
  }

  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = callerSignal ? anySignal([callerSignal, deadline]) : deadline;
  const ownDeadline = (err) => (deadline.aborted && !callerSignal?.aborted ? timeoutError(timeoutMs) : err);

  let res;
  try {
    res = await fetch(path, { ...fetchOptions, headers, credentials: 'include', signal });
  } catch (err) {
    throw ownDeadline(err);
  }

  if (!res.ok) {
    const data = await res.json().catch(() => null /* no JSON body: errorFromBody makes the error from the status */);
    if (deadline.aborted && !callerSignal?.aborted) throw timeoutError(timeoutMs);
    const err = errorFromBody(data, res.status);
    if (isSessionLost(err)) leaveForLogin(err);
    throw err;
  }

  if (res.headers.get('content-type')?.includes('application/json')) {
    try {
      return await res.json();
    } catch (err) {
      throw ownDeadline(err);
    }
  }

  return res;
}
