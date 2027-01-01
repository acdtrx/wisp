/*
 * A console upgrade Wisp refuses is answered and its connection closed
 * (docs/specs/CONSOLE.md): the server hangs up, whatever the client does.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import Fastify from 'fastify';

const dir = mkdtempSync(path.join(tmpdir(), 'wisp-console-upgrade-test-'));
writeFileSync(path.join(dir, 'wisp-config.json'), '{}');
// config.js reads the path when it loads: set it before the app is imported.
process.env.WISP_CONFIG_PATH = path.join(dir, 'wisp-config.json');

let app;
let port;

before(async () => {
  const { setPassword } = await import('../lib/password.js');
  await setPassword('a-password');
  const { buildApp } = await import('../app.js');
  ({ app } = await buildApp(Fastify({ logger: { level: 'silent' } }).log));
  await app.listen({ port: 0, host: '127.0.0.1' });
  ({ port } = app.server.address());
});

after(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A session's cookie. */
async function signIn() {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'a-password' } });
  assert.equal(res.statusCode, 200);
  return res.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
}

/** Ask for an upgrade and never hang up: what the server sent, once it closed the connection. */
function upgrade(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    let answer = '';
    // A connection the server keeps would hold the app's close, and the test run with it.
    const kept = setTimeout(() => { socket.destroy(); reject(new Error(`the server kept the connection after: ${answer.split('\r\n')[0]}`)); }, 2000);
    socket.on('data', (data) => { answer += data; });
    socket.on('error', reject);
    socket.on('end', () => { clearTimeout(kept); socket.destroy(); resolve(answer); });
    const lines = [
      `GET ${url} HTTP/1.1`, 'Host: wisp.local', 'Connection: Upgrade', 'Upgrade: websocket',
      'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
    ];
    socket.write(`${lines.join('\r\n')}\r\n\r\n`);
  });
}

for (const [what, url, headers, status] of [
  ['with no session', '/ws/console/web/vnc', async () => ({}), 401],
  ['with a session that is none', '/ws/container-console/web', async () => ({ Cookie: 'wisp_session=nothing' }), 401],
  ['for a name no VM can have', '/ws/console/a%20b/vnc', async () => ({ Cookie: await signIn() }), 400],
  ['on a path that is no console', '/ws/nothing', async () => ({}), 404],
]) {
  test(`an upgrade ${what} is answered ${status} and the server hangs up`, async () => {
    const answer = await upgrade(url, await headers());
    assert.match(answer, new RegExp(`^HTTP/1\\.1 ${status} `));
  });
}
