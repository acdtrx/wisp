/*
 * A sign-out ends the session on the server (docs/specs/AUTH.md, Sessions): its
 * cookies are refused wherever a copy of them is, its streams and consoles are
 * closed, and the other sessions go on. The VM's VNC port is a local server that
 * only reads.
 */
import { after, before, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import Fastify from 'fastify';

const FIRST_PASSWORD = 'first-password';
const SECOND_PASSWORD = 'second-password';
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const dir = mkdtempSync(path.join(tmpdir(), 'wisp-sign-out-test-'));
writeFileSync(path.join(dir, 'wisp-config.json'), '{}');
// config.js reads the path when it loads: set it before the app is imported.
process.env.WISP_CONFIG_PATH = path.join(dir, 'wisp-config.json');

/** What the consoles sent to the VM. */
let vncInput = '';
const vnc = createServer((socket) => {
  socket.on('error', () => { /* the console was closed under it */ });
  socket.on('data', (data) => { vncInput += data; });
});
await new Promise((resolve) => vnc.listen(0, '127.0.0.1', resolve));
const vmManager = await import('../lib/vmManager/index.js');
mock.module(new URL('../lib/vmManager/index.js', import.meta.url).href, {
  exports: { ...vmManager, getVNCPort: async () => vnc.address().port },
});
/** Where a container's logs stream waits, before it opens: the test's to hold. */
let beforeLogs = async () => {};
const containerManager = await import('../lib/containerManager/index.js');
mock.module(new URL('../lib/containerManager/index.js', import.meta.url).href, {
  exports: { ...containerManager, resolveRunId: async () => { await beforeLogs(); return null; } },
});

let app;

before(async () => {
  const { setPassword } = await import('../lib/auth.js');
  await setPassword(FIRST_PASSWORD);
  const { buildApp } = await import('../app.js');
  ({ app } = await buildApp(Fastify({ logger: { level: 'silent' } }).log));
});

after(async () => {
  mock.timers.reset();
  await app?.close();
  await new Promise((resolve) => vnc.close(resolve));
  rmSync(dir, { recursive: true, force: true });
});

/** The session a response's cookies carry: the headers a browser sends with a write. */
function sessionOf(res) {
  const cookies = Object.fromEntries(res.cookies.map((c) => [c.name, c.value]));
  assert.ok(cookies.wisp_session && cookies.wisp_csrf);
  return { cookie: `wisp_session=${cookies.wisp_session}; wisp_csrf=${cookies.wisp_csrf}`, 'x-csrf-token': cookies.wisp_csrf };
}

async function signIn(password = FIRST_PASSWORD) {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password } });
  assert.equal(res.statusCode, 200);
  return sessionOf(res);
}

async function signOut(session) {
  const res = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: session });
  assert.equal(res.statusCode, 204);
  for (const name of ['wisp_session', 'wisp_csrf']) {
    const last = res.cookies.findLast((c) => c.name === name);
    assert.deepEqual([last.value, last.maxAge], ['', 0], name);
  }
}

const read = (session) => app.inject({ method: 'GET', url: '/api/settings', headers: session });

async function assertRefused(session) {
  const res = await read(session);
  assert.equal(res.statusCode, 401);
  assert.equal(res.json().error, 'AUTH_INVALID');
}

/** A stream's answer: its status, and its body as it comes. */
async function requestStream(url, session) {
  const res = await app.inject({ method: 'GET', url, headers: { cookie: session.cookie }, payloadAsStream: true });
  return { status: res.statusCode, body: res.stream() };
}

async function assertStreamRefused({ status, body }) {
  assert.equal(status, 401);
  assert.equal(JSON.parse((await body.toArray()).join('')).error, 'AUTH_INVALID');
}

/** An open events stream; `closed` resolves once the server closed it. */
async function openStream(session) {
  const { status, body } = await requestStream('/api/events', session);
  assert.equal(status, 200);
  body.on('error', () => { /* cut, not ended: closed all the same */ });
  body.resume();
  return { body, closed: new Promise((resolve) => { body.once('close', resolve); }) };
}

const CONSOLE_URL = '/ws/console/web/vnc';
const connectConsole = (session) => app.injectWS(CONSOLE_URL, {
  headers: { cookie: session.cookie, host: 'wisp.local', origin: 'http://wisp.local' },
});

/** An open VM console; `closed` resolves with its close code and reason. */
async function openConsole(session) {
  const ws = await connectConsole(session);
  return { ws, closed: new Promise((resolve) => { ws.once('close', (code, reason) => resolve({ code, reason: String(reason) })); }) };
}

test('a signed-out cookie is refused on a REST route, a stream and a WebSocket upgrade', async () => {
  const session = await signIn();
  assert.equal((await read(session)).statusCode, 200);
  await signOut(session);

  await assertRefused(session);
  await assertStreamRefused(await requestStream('/api/events', session));
  await assert.rejects(connectConsole(session), /Unexpected server response: 401/);
  // The refused upgrade's body, which a WebSocket client does not show.
  const upgrade = await app.inject({ method: 'GET', url: CONSOLE_URL, headers: { cookie: session.cookie } });
  assert.equal(upgrade.json().error, 'AUTH_INVALID');
});

test('a sign-out closes its own session\'s stream and console, and leaves another session\'s open', async () => {
  const [first, second] = [await signIn(), await signIn()];
  const firstStream = await openStream(first);
  const firstConsole = await openConsole(first);
  const secondStream = await openStream(second);
  const secondConsole = await openConsole(second);

  await signOut(first);

  await firstStream.closed;
  assert.deepEqual(await firstConsole.closed, { code: 1008, reason: 'signed out' });
  assert.equal((await read(second)).statusCode, 200);
  assert.equal(secondStream.body.closed, false);
  assert.equal(secondConsole.ws.readyState, secondConsole.ws.OPEN);

  await signOut(second);
  await Promise.all([secondStream.closed, secondConsole.closed]);
});

test('what a console still sends after the sign-out does not reach the VM, and its socket is cut', async () => {
  const session = await signIn();
  const connected = once(vnc, 'connection');
  const { ws, closed } = await openConsole(session);
  const [input] = await connected;
  ws.send('before');
  await once(input, 'data');

  ws.pause(); // a client that does not answer the close
  await signOut(session);
  ws.send('after');
  await once(input, 'close');
  assert.equal(vncInput, 'before');
  ws.resume();
  await closed;
});

test('a stream still on its way to open at the sign-out is refused', async () => {
  const session = await signIn();
  let arrived;
  let release;
  const arrival = new Promise((resolve) => { arrived = resolve; });
  beforeLogs = () => new Promise((resolve) => { release = resolve; arrived(); });
  const logs = requestStream('/api/containers/web/logs', session);
  await arrival;
  await signOut(session);
  release();
  await assertStreamRefused(await logs);
});

test('a sign-out ends the cookies issued before and after a re-issue alike', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    for (const signedOutWith of ['issued', 'reissued']) {
      const issued = await signIn();
      mock.timers.tick(2 * HOUR_MS);
      const reissued = sessionOf(await read(issued));
      assert.notEqual(reissued.cookie, issued.cookie);
      assert.equal((await read(issued)).statusCode, 200);

      await signOut({ issued, reissued }[signedOutWith]);
      await assertRefused(issued);
      await assertRefused(reissued);
    }
  } finally {
    mock.timers.reset();
  }
});

/** The status and error code another process's app, over the same config folder, answers `session`. */
async function readAfterRestart(session) {
  const script = `
    import Fastify from 'fastify';
    import { buildApp } from ${JSON.stringify(new URL('../app.js', import.meta.url).href)};
    const { app } = await buildApp(Fastify({ logger: { level: 'silent' } }).log);
    const res = await app.inject({ method: 'GET', url: '/api/settings', headers: { cookie: process.env.TEST_COOKIE } });
    process.stdout.write(JSON.stringify([res.statusCode, res.json().error ?? null]), () => process.exit(0));
  `;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], {
    cwd: import.meta.dirname, env: { ...process.env, TEST_COOKIE: session.cookie }, timeout: 8000,
  });
  return JSON.parse(stdout);
}

test('a session signed out is refused after a restart, and one that was not goes on', async () => {
  const [ended, kept] = [await signIn(), await signIn()];
  await signOut(ended);
  assert.deepEqual(await readAfterRestart(ended), [401, 'AUTH_INVALID']);
  assert.deepEqual(await readAfterRestart(kept), [200, null]);
});

test('an ended session is forgotten at a sign-out after its cookies expired, and not before', async () => {
  const recorded = () => JSON.parse(readFileSync(path.join(dir, 'ended-sessions.json'), 'utf8')).sessions.length;
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 30 * DAY_MS }); // past every other test's sign-outs
  try {
    const first = await signIn();
    await signOut(first);
    assert.equal(recorded(), 1);

    mock.timers.tick(7 * DAY_MS - 1000);
    await signOut(await signIn());
    assert.equal(recorded(), 2);
    await assertRefused(first);

    mock.timers.tick(1000);
    await signOut(await signIn());
    assert.equal(recorded(), 2); // the second and the third: the first is forgotten
    await assertRefused(first); // its cookie has expired
  } finally {
    mock.timers.reset();
  }
});

// Last: it changes the password the other tests sign in with.
test('a password change ends every session and gives the browser that made it a new one', async () => {
  const [changing, other] = [await signIn(), await signIn()];
  const streams = [await openStream(changing), await openStream(other)];
  const res = await app.inject({
    method: 'POST', url: '/api/auth/change-password', headers: changing,
    payload: { currentPassword: FIRST_PASSWORD, newPassword: SECOND_PASSWORD },
  });
  assert.equal(res.statusCode, 204);
  await Promise.all(streams.map((s) => s.closed));
  await assertRefused(other);
  await assertRefused(changing);
  const renewed = sessionOf(res);
  assert.equal((await read(renewed)).statusCode, 200);

  await signOut(renewed);
  await assertRefused(renewed);
  assert.equal((await read(await signIn(SECOND_PASSWORD))).statusCode, 200);
});
