/*
 * A deliberate sign-out (docs/specs/AUTH.md, Losing the session): whatever the tab has
 * open or in flight, it lands on `/login?sso=signedout`, and the last signal the other
 * tabs get is the sign-out's.
 */
import { afterEach, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';

import { installBrowser, installFetch, jsonResponse, respondWithStream, settle } from '../testing/fakeBrowser.js';

// One browser for the file: client.js listens on the window it loads with.
const browser = installBrowser();
const { useAuthStore } = await import('./authStore.js');
const { awaitJob } = await import('./backgroundJobsStore.js');
const { api, LOGIN_NOTICE_KEY } = await import('../api/client.js');

const LOGOUT = '/api/auth/logout';
const SIGNED_OUT_PAGE = '/login?sso=signedout';
const lostSession = (error = 'AUTH_INVALID') => jsonResponse({ error, detail: 'Sign in again' }, 401);
const noContent = () => new Response(null, { status: 204 });
const signOut = () => useAuthStore.getState().logout();
const notice = () => browser.sessionStorage.getItem(LOGIN_NOTICE_KEY);

const dispatch = (type, fields) => browser.window.dispatchEvent(Object.assign(new Event(type), fields));
/** What this tab sees when another one writes the sign-out signal. */
const signalFromAnotherTab = (reason) => dispatch('storage', { key: 'wisp_logout', newValue: `${reason}:1` });

let net;

beforeEach(() => {
  net = installFetch();
  mock.timers.enable({ apis: ['setTimeout'] });
  browser.window.location.href = '';
  browser.localStorage.removeItem('wisp_logout');
  browser.sessionStorage.removeItem(LOGIN_NOTICE_KEY);
  dispatch('pageshow', { persisted: true }); // a page that is not leaving, as after a load
});

afterEach(() => mock.timers.reset());

function assertSignedOut() {
  assert.equal(browser.window.location.href, SIGNED_OUT_PAGE);
  assert.match(browser.localStorage.getItem('wisp_logout'), /^signedout:\d+$/);
  assert.equal(notice(), null);
}

test('the other tabs are told before the server ends the session they share', async () => {
  const signedOut = signOut();
  const request = await net.nextExact(LOGOUT); // not answered yet
  assert.match(browser.localStorage.getItem('wisp_logout'), /^signedout:\d+$/);
  assert.equal(browser.window.location.href, '');

  request.respond(noContent());
  await signedOut;
  assertSignedOut();
});

test('a followed job whose stream the sign-out cuts, before its answer or after, takes no tab elsewhere', async () => {
  const progress = '/api/jobs/j1/progress';
  void awaitJob('j1');
  const stream = respondWithStream(await net.nextExact(progress));
  await settle();

  const signedOut = signOut();
  const request = await net.nextExact(LOGOUT);
  stream.drop();
  await settle();
  mock.timers.tick(1100); // the stream's first retry
  const retry = await net.nextExact(progress);
  request.respond(noContent());
  await signedOut;
  assertSignedOut();

  retry.respond(lostSession('AUTH_REQUIRED'));
  await settle();
  mock.timers.tick(60_000);
  await settle();
  assertSignedOut();
  assert.equal(net.made(progress).length, 2);
});

test('two overlapping sign-outs end as one', async () => {
  const both = [signOut(), signOut()];
  const [first, second] = [await net.nextExact(LOGOUT), await net.nextExact(LOGOUT)];
  second.respond(lostSession());
  await settle();
  first.respond(noContent());
  await Promise.all(both);
  assertSignedOut();
});

test('a sign-out whose session is already gone is a sign-out', async () => {
  const signedOut = signOut();
  (await net.nextExact(LOGOUT)).respond(lostSession());
  await signedOut;
  assertSignedOut();
});

test('a call refused while the sign-out waits for its answer takes no tab elsewhere', async () => {
  const signedOut = signOut();
  const request = await net.nextExact(LOGOUT);
  const call = assert.rejects(api('/api/host'), { code: 'AUTH_INVALID' });
  (await net.nextExact('/api/host')).respond(lostSession());
  await call;
  assert.equal(browser.window.location.href, '');
  request.respond(noContent());
  await signedOut;
  assertSignedOut();
});

test("another tab's sign-out takes this one along, and neither its own refused call nor a late signal changes that", async () => {
  const call = assert.rejects(api('/api/host'), { code: 'AUTH_INVALID' });
  const request = await net.nextExact('/api/host');
  signalFromAnotherTab('signedout');
  request.respond(lostSession());
  await call;
  signalFromAnotherTab('expired');
  assert.equal(browser.window.location.href, SIGNED_OUT_PAGE);
  assert.equal(browser.localStorage.getItem('wisp_logout'), null, 'this tab signals nothing');
});

test('a sign-out the server could not record leaves its message for the login page', async () => {
  const detail = 'You are signed out, but Wisp could not record it';
  const signedOut = signOut();
  (await net.nextExact(LOGOUT)).respond(jsonResponse({ error: 'INTERNAL_ERROR', detail }, 500));
  await signedOut;
  assert.equal(browser.window.location.href, SIGNED_OUT_PAGE);
  assert.equal(notice(), detail);
});

test('a sign-out the server did not answer says that the browser may still be signed in', async () => {
  const signedOut = signOut();
  (await net.nextExact(LOGOUT)).respond(Promise.reject(new TypeError('Failed to fetch')));
  await signedOut;
  assert.equal(browser.window.location.href, SIGNED_OUT_PAGE);
  assert.match(notice(), /may still be signed in/);
});
