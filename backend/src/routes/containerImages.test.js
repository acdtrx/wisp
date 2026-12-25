/*
 * What uses each image reaches both readers alike: GET /api/containers/images and MCP's
 * list_images, through the real app, with lib/containerImages.js and the container
 * list mocked (node --test --experimental-test-module-mocks): no host is behind them.
 */
import { after, before, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import Fastify from 'fastify';

import * as containerManager from '../lib/containerManager/index.js';

const READ_TOKEN = 'wisp_read_container-images-test-token';

const dir = mkdtempSync(path.join(tmpdir(), 'wisp-container-images-test-'));
writeFileSync(path.join(dir, 'wisp-config.json'), JSON.stringify({
  apiTokens: [{
    id: 'read', label: 'read', scope: 'read', tokenHash: createHash('sha256').update(READ_TOKEN).digest('hex'),
    createdAt: '2026-01-01T00:00:00.000Z',
  }],
}));
// config.js reads the path when it loads: set it before the app is imported.
process.env.WISP_CONFIG_PATH = path.join(dir, 'wisp-config.json');

const image = (tag, usedBy) => ({
  name: `localhost/app:${tag}`, digest: `sha256:${tag}`, size: 1000, updated: '2026-01-10T10:00:00.000Z', usedBy,
});
const IMAGES = [
  image('1', []),
  image('2', [{ kind: 'container', name: 'web' }, { kind: 'runner', name: 'nightly' }]),
  image('3', null),
];
mock.module(new URL('../lib/containerImages.js', import.meta.url).href, {
  exports: { listImagesWithUsers: async () => IMAGES, subscribeImageListChange: () => () => {} },
});
// list_images reads the containers too, for the updates it names.
mock.module(new URL('../lib/containerManager/index.js', import.meta.url).href, {
  exports: {
    ...containerManager,
    listContainers: async () => [{ name: 'web', image: 'localhost/app:2', updateAvailable: true }, { name: 'db', image: 'localhost/app:1' }],
  },
});

let app;

before(async () => {
  const { buildApp } = await import('../app.js');
  ({ app } = await buildApp(Fastify({ logger: { level: 'silent' } }).log));
});

after(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

const headers = { authorization: `Bearer ${READ_TOKEN}` };

test('the image list and list_images carry the same usedBy: its users, none, or not known', async () => {
  const rest = await app.inject({ method: 'GET', url: '/api/containers/images', headers });
  assert.equal(rest.statusCode, 200, rest.body);
  assert.deepEqual(rest.json(), IMAGES);
  const mcp = await app.inject({
    method: 'POST', url: '/mcp', headers,
    payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_images', arguments: {} } },
  });
  const { images, updatesAvailable } = mcp.json().result.structuredContent;
  assert.deepEqual(images, IMAGES);
  assert.deepEqual(updatesAvailable, [{ container: 'web', image: 'localhost/app:2' }]);
});
