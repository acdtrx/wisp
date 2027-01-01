import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { installBrowser } from '../testing/fakeBrowser.js';
import { installXhr } from '../testing/fakeXhr.js';

let xhr;
let uploadMountFile;

beforeEach(async () => {
  installBrowser();
  xhr = installXhr();
  ({ uploadMountFile } = await import('./containers.js'));
});

test('a file over the file mount limit is refused before anything is sent, with the server\'s code', async () => {
  const tooLarge = { size: 1024 ** 3 + 1 };
  await assert.rejects(
    uploadMountFile('web', 'config', tooLarge),
    (err) => err.code === 'UPLOAD_TOO_LARGE' && err.status === 413 && /up to 1\.0 GB/.test(err.detail),
  );
  assert.equal(xhr.requests.length, 0);
});

test('a file within the file mount limit is sent', async () => {
  const sent = uploadMountFile('web', 'config', new Blob(['data']));
  assert.equal(xhr.requests.length, 1);
  assert.equal(xhr.last().url, '/api/containers/web/mounts/config/file');
  xhr.last().respond(204);
  await sent;
});
