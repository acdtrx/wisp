import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Fastify from 'fastify';
import multipart from '@fastify/multipart';

import { stageSingleMultipartFile } from './multipartUpload.js';

/** A multipart body with one file part of `size` bytes. */
function fileBody(size) {
  const boundary = 'wisp-test-boundary';
  const payload = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="f.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`),
    Buffer.alloc(size, 0x61),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

/** An app whose one route stages its upload under `dir`, with the route's own limit when `limit` is given. */
async function appStagingInto(dir, limit) {
  const app = Fastify();
  await app.register(multipart, { limits: { fileSize: 1024 * 1024 } });
  app.post('/upload', async (request, reply) => {
    try {
      await stageSingleMultipartFile(request, join(dir, 'staged'), limit ? { limit } : {});
      return reply.code(204).send();
    } catch (err) {
      return reply.code(413).send({ code: err.code, message: err.message });
    }
  });
  return app;
}

test('an upload with a limit of its own takes a file up to it, and refuses a larger one naming the limit', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'wisp-multipart-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const app = await appStagingInto(dir, { bytes: 1000, text: '1000 bytes' });
  t.after(() => app.close());

  const within = await app.inject({ method: 'POST', url: '/upload', ...fileBody(1000) });
  assert.equal(within.statusCode, 204);
  assert.equal((await readFile(join(dir, 'staged'))).length, 1000);
  await rm(join(dir, 'staged'));

  const over = await app.inject({ method: 'POST', url: '/upload', ...fileBody(1001) });
  assert.equal(over.statusCode, 413);
  assert.deepEqual(over.json(), { code: 'UPLOAD_TOO_LARGE', message: 'File too large: this upload takes up to 1000 bytes' });
});

test('an upload with no limit of its own has the multipart one', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'wisp-multipart-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const app = await appStagingInto(dir, null);
  t.after(() => app.close());

  const within = await app.inject({ method: 'POST', url: '/upload', ...fileBody(2000) });
  assert.equal(within.statusCode, 204);
  await rm(join(dir, 'staged'));

  const over = await app.inject({ method: 'POST', url: '/upload', ...fileBody(1024 * 1024 + 1) });
  assert.deepEqual(over.json(), { code: 'UPLOAD_TOO_LARGE', message: 'File too large' });
});
