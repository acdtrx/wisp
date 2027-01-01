import { test } from 'node:test';
import assert from 'node:assert/strict';

import { installBrowser, installFetch } from '../testing/fakeBrowser.js';

test('a sign-out tells the other tabs before the server ends the session they share', async () => {
  const browser = installBrowser();
  const net = installFetch();
  const { useAuthStore } = await import('./authStore.js');

  const signedOut = useAuthStore.getState().logout();
  const request = await net.nextExact('/api/auth/logout'); // not answered yet
  assert.match(browser.localStorage.getItem('wisp_logout'), /^signedout:\d+$/);

  request.respond(new Response(null, { status: 204 }));
  await signedOut;
  assert.equal(useAuthStore.getState().authenticated, false);
});
