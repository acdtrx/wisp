/*
 * What the VM routes take: a key a VM's create or edit does not have is refused.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import Fastify from 'fastify';

const TOKEN = 'wisp_admin_vm-routes-test-token';
const dir = mkdtempSync(path.join(tmpdir(), 'wisp-vm-routes-test-'));
writeFileSync(path.join(dir, 'wisp-config.json'), JSON.stringify({
  apiTokens: [{
    id: 'admin', label: 'admin', scope: 'admin', tokenHash: createHash('sha256').update(TOKEN).digest('hex'),
    createdAt: '2026-01-01T00:00:00.000Z',
  }],
}));
// config.js reads the path when it loads: set it before the app is imported.
process.env.WISP_CONFIG_PATH = path.join(dir, 'wisp-config.json');

let app;

before(async () => {
  const { buildApp } = await import('../app.js');
  ({ app } = await buildApp(Fastify({ logger: { level: 'silent' } }).log));
});
after(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

test('no request names a machine or a CPU model', async () => {
  const headers = { authorization: `Bearer ${TOKEN}` };
  for (const [key, value] of [['machineType', 'q35'], ['cpuMode', 'host-passthrough']]) {
    for (const [method, url, payload] of [
      ['POST', '/api/vms', { name: 'v', profile: 'linux' }],
      ['PATCH', '/api/vms/v', { vcpus: 2 }],
    ]) {
      const res = await app.inject({ method, url, headers, payload: { ...payload, [key]: value } });
      assert.equal(res.statusCode, 400, `${method} ${key}`);
      assert.match(res.body, new RegExp(key));
    }
  }
});
