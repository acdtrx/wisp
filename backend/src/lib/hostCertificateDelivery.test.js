/*
 * The delivery of the host's certificate passes over a broken container, with the
 * manager, the apps and the delivery itself mocked (node --test --experimental-test-module-mocks).
 */
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';

import { createAppError } from './appErrors.js';

const delivered = [];
const mockModule = (path, exports) => mock.module(new URL(path, import.meta.url).href, { exports });
mockModule('./containerManager/index.js', {
  listContainers: async () => ['web', 'bad', 'proxy'].map((name) => ({ name })),
  getContainerConfig: async (name) => {
    if (name === 'bad') throw createAppError('PARSE_ERROR', 'The configuration of container "bad" is not valid JSON');
    return { name };
  },
  getMountFileTextContent: assert.fail,
});
mockModule('./containerApps/index.js', { usesHostCertificate: () => true });
mockModule('./containerOperations.js', {
  deliverHostCertificate: async (name) => {
    delivered.push(name);
    return { delivered: true, requiresRestart: false };
  },
});

const { deliverToAppContainers } = await import('./hostCertificate.js');

test('a broken container is passed over with a line that names it, and the others get the certificate', async () => {
  const warned = [];
  await deliverToAppContainers('test', { info() {}, warn: (fields) => warned.push([fields.container, fields.code]) });
  assert.deepEqual(delivered, ['web', 'proxy']);
  assert.deepEqual(warned, [['bad', 'PARSE_ERROR']]);
});
