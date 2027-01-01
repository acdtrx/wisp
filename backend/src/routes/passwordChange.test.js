/*
 * A changed password is the one that signs in, exactly as it was typed.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import Fastify from 'fastify';

const FIRST = 'first-password';
const SPACED = ' spaced password ';

const dir = mkdtempSync(path.join(tmpdir(), 'wisp-password-change-test-'));
writeFileSync(path.join(dir, 'wisp-config.json'), '{}');
// config.js reads the path when it loads: set it before the app is imported.
process.env.WISP_CONFIG_PATH = path.join(dir, 'wisp-config.json');

let app;

before(async () => {
  const { setPassword } = await import('../lib/password.js');
  await setPassword(FIRST);
  const { buildApp } = await import('../app.js');
  ({ app } = await buildApp(Fastify({ logger: { level: 'silent' } }).log));
});

after(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

const login = (password) => app.inject({ method: 'POST', url: '/api/auth/login', payload: { password } });

test('a password with a space at each end signs in as typed, and not without its spaces', async () => {
  const cookies = Object.fromEntries((await login(FIRST)).cookies.map((c) => [c.name, c.value]));
  const changed = await app.inject({
    method: 'POST',
    url: '/api/auth/change-password',
    headers: { cookie: `wisp_session=${cookies.wisp_session}; wisp_csrf=${cookies.wisp_csrf}`, 'x-csrf-token': cookies.wisp_csrf },
    payload: { currentPassword: FIRST, newPassword: SPACED },
  });
  assert.equal(changed.statusCode, 204);

  assert.equal((await login(SPACED)).statusCode, 200);
  const trimmed = await login(SPACED.trim());
  assert.equal(trimmed.statusCode, 401);
  assert.equal(trimmed.json().error, 'LOGIN_FAILED');
});
