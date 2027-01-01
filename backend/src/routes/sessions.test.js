/*
 * The sessions Wisp keeps (docs/specs/AUTH.md, Sessions), through the routes and
 * config/sessions.json: how long one lasts, what the file holds, a file that is
 * not Wisp's, and a request or a sign-in that meets a change of the password. A
 * sign-out is signOut.test.js's, and the password's file passwordFile.test.js's.
 */
import { after, before, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { once } from 'node:events';
import fs, { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

import Fastify from 'fastify';

const run = promisify(execFile);
const PASSWORD = 'first-password';
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** An install folder each for the app and for every damaged file, under one folder. */
const root = mkdtempSync(path.join(tmpdir(), 'wisp-sessions-test-'));
function makeInstall(name) {
  const config = path.join(root, name, 'config');
  mkdirSync(config, { recursive: true });
  writeFileSync(path.join(config, 'wisp-config.json'), '{}');
  return config;
}
const config = makeInstall('wisp');
const sessionsPath = path.join(config, 'sessions.json');
const passwordPath = path.join(config, 'wisp-password');
// config.js reads the path when it loads: set it before the app is imported.
process.env.WISP_CONFIG_PATH = path.join(config, 'wisp-config.json');

let app;

before(async () => {
  const { setPassword } = await import('../lib/password.js');
  await setPassword(PASSWORD);
  const { buildApp } = await import('../app.js');
  ({ app } = await buildApp(Fastify({ logger: { level: 'silent' } }).log));
});

after(async () => {
  mock.timers.reset();
  await app?.close();
  rmSync(root, { recursive: true, force: true });
});

/** The values of a response's two cookies, and the headers a browser sends with them. */
function sessionOf(res) {
  const { wisp_session: token, wisp_csrf: csrf } = Object.fromEntries(res.cookies.map((c) => [c.name, c.value]));
  assert.ok(token && csrf);
  return { token, csrf, headers: { cookie: `wisp_session=${token}; wisp_csrf=${csrf}`, 'x-csrf-token': csrf } };
}

async function signIn(password = PASSWORD) {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password } });
  assert.equal(res.statusCode, 200);
  return sessionOf(res);
}

const read = ({ headers }) => app.inject({ method: 'GET', url: '/api/settings', headers });

async function assertRefused(session) {
  const res = await read(session);
  assert.equal(res.statusCode, 401);
  assert.equal(res.json().error, 'AUTH_INVALID');
}

const sessionsFile = () => readFileSync(sessionsPath, 'utf8');
const storedSessions = () => JSON.parse(sessionsFile()).sessions;

test('the file is the owner\'s alone, gains a session at a sign-in, loses it at the sign-out, and never holds its token', async () => {
  await signIn();
  const before = storedSessions();
  const session = await signIn();
  assert.equal(storedSessions().length, before.length + 1);
  assert.equal(statSync(sessionsPath).mode & 0o777, 0o600);
  assert.ok(!sessionsFile().includes(session.token));
  assert.ok(!sessionsFile().includes(session.csrf));

  const out = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: session.headers });
  assert.equal(out.statusCode, 204);
  assert.deepEqual(storedSessions(), before);
});

test('a session lasts 7 days from its last use, and a lapsed one leaves the file', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 30 * DAY_MS }); // every other test's session has lapsed
  try {
    const [used, unused] = [await signIn(), await signIn()];
    mock.timers.tick(6 * DAY_MS);
    assert.equal((await read(used)).statusCode, 200);

    mock.timers.tick(DAY_MS); // day 7
    await assertRefused(unused);
    assert.equal((await read(used)).statusCode, 200);

    mock.timers.tick(7 * DAY_MS - 1); // 7 days from that use, less a moment
    await signIn();
    assert.equal(storedSessions().length, 2); // the used one and the new one
    mock.timers.tick(1);
    await assertRefused(used);
    await signIn();
    assert.equal(storedSessions().length, 2); // the two new ones
  } finally {
    mock.timers.reset();
  }
});

test('a use is recorded, and both cookies set again as they are, once an hour passed; in between nothing is written', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    const session = await signIn();
    const written = statSync(sessionsPath).ino; // every write is another file, renamed into place
    mock.timers.tick(HOUR_MS - 1);
    assert.deepEqual((await read(session)).cookies, []);
    await sleep(50);
    assert.equal(statSync(sessionsPath).ino, written);

    mock.timers.tick(1);
    const res = await read(session);
    assert.deepEqual(res.cookies.map((c) => [c.name, c.value, c.maxAge]), [
      ['wisp_session', session.token, 7 * 86400], ['wisp_csrf', session.csrf, 7 * 86400],
    ]);
    const now = new Date().toISOString();
    while (!storedSessions().some((s) => s.lastUsedAt === now)) await sleep(5);
    assert.deepEqual((await read(session)).cookies, []);
  } finally {
    mock.timers.reset();
  }
});

test('a console opened after the hour leaves the cookies to the next request, which can set them', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    const session = await signIn();
    mock.timers.tick(HOUR_MS);
    const ws = await app.injectWS('/ws/console/web/vnc', { headers: { ...session.headers, host: 'wisp.local', origin: 'http://wisp.local' } });
    await once(ws, 'close'); // there is no such VM here
    assert.equal(sessionOf(await read(session)).token, session.token);
    // Cuts the server's end, which no client of an injected socket does: it would hold the test for 30 s.
    await app.inject({ method: 'POST', url: '/api/auth/logout', headers: session.headers });
  } finally {
    mock.timers.reset();
  }
});

test('a cookie of the release before, a token signed with the password\'s key, is refused', async () => {
  const key = Buffer.from(readFileSync(passwordPath, 'utf8').trim().split(':')[2], 'hex');
  const now = Math.floor(Date.now() / 1000);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const signed = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ iat: now, exp: now + 86400 })}`;
  const token = `${signed}.${createHmac('sha256', key).update(signed).digest('base64url')}`;
  await assertRefused({ headers: { cookie: `wisp_session=${token}; wisp_csrf=x` } });
});

/**
 * Another Wisp over the config folder `dir`: its answers to a stored cookie, to a
 * sign-in, to the new session's read and to its sign-out, and what it warned of.
 */
async function startOver(dir, cookie, { signOut = false } = {}) {
  const script = `
    import Fastify from 'fastify';
    import { setLog } from ${JSON.stringify(new URL('../lib/log.js', import.meta.url).href)};
    import { loadPassword } from ${JSON.stringify(new URL('../lib/password.js', import.meta.url).href)};
    import { loadSessions } from ${JSON.stringify(new URL('../lib/sessions.js', import.meta.url).href)};
    import { buildApp } from ${JSON.stringify(new URL('../app.js', import.meta.url).href)};
    const warnings = [];
    const log = Fastify({ logger: { level: 'silent' } }).log;
    setLog({ warn: (_fields, message) => { warnings.push(message); } });
    loadPassword();
    loadSessions();
    const { app } = await buildApp(log);
    const read = (cookie) => app.inject({ method: 'GET', url: '/api/settings', headers: { cookie } });
    const before = (await read(process.env.TEST_COOKIE)).statusCode;
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: ${JSON.stringify(PASSWORD)} } });
    const { wisp_session, wisp_csrf } = Object.fromEntries(login.cookies.map((c) => [c.name, c.value]));
    const own = \`wisp_session=\${wisp_session}; wisp_csrf=\${wisp_csrf}\`;
    const after = (await read(own)).statusCode;
    let logout = null;
    if (process.env.TEST_SIGN_OUT) {
      const res = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: own, 'x-csrf-token': wisp_csrf } });
      logout = [res.statusCode, (await read(own)).statusCode];
    }
    process.stdout.write(JSON.stringify({ before, login: login.statusCode, after, logout, warnings }), () => process.exit(0));
  `;
  const { stdout } = await run(process.execPath, ['--input-type=module', '-e', script], {
    cwd: import.meta.dirname,
    env: { ...process.env, WISP_CONFIG_PATH: path.join(dir, 'wisp-config.json'), TEST_COOKIE: cookie, TEST_SIGN_OUT: signOut ? '1' : '' },
    timeout: 8000,
  });
  return JSON.parse(stdout);
}

test('a sessions file that is damaged, of another shape or missing signs everyone out, and the next sign-in leaves a good one', async () => {
  const { headers: { cookie } } = await signIn();
  const good = sessionsFile();
  const NOT_WISPS = 'The sessions file is not what Wisp writes: everyone has to sign in again';
  const cases = {
    intact: { text: good, before: 200, warnings: [] },
    missing: { text: null, before: 401, warnings: [] },
    garbage: { text: '\0\0not json', before: 401, warnings: [NOT_WISPS] },
    truncated: { text: good.slice(0, -20), before: 401, warnings: [NOT_WISPS] },
    shape: { text: good.replace('"sessions"', '"others"'), before: 401, warnings: [NOT_WISPS] },
    date: { text: good.replaceAll(/"lastUsedAt": "\d{4}-\d{2}/g, '"lastUsedAt": "2026-99'), before: 401, warnings: [] },
  };
  await Promise.all(Object.entries(cases).map(async ([name, { text, before, warnings }]) => {
    const dir = makeInstall(name);
    writeFileSync(path.join(dir, 'wisp-password'), readFileSync(passwordPath));
    if (text !== null) writeFileSync(path.join(dir, 'sessions.json'), text);
    const answers = await startOver(dir, cookie);
    assert.deepEqual(answers, { before, login: 200, after: 200, logout: null, warnings }, name);
    const { sessions } = JSON.parse(readFileSync(path.join(dir, 'sessions.json'), 'utf8'));
    assert.equal(sessions.length, name === 'intact' ? storedSessions().length + 1 : 1, name);
  }));
});

test('with a sessions file that cannot be read or written a sign-in works, and a sign-out says it was not recorded', async () => {
  const dir = makeInstall('unwritable');
  writeFileSync(path.join(dir, 'wisp-password'), readFileSync(passwordPath));
  mkdirSync(path.join(dir, 'sessions.json')); // no file can be read from it, or renamed over it
  const answers = await startOver(dir, 'wisp_session=x', { signOut: true });
  assert.deepEqual(answers, {
    before: 401, login: 200, after: 200, logout: [500, 401],
    warnings: [
      'The sessions file cannot be read: everyone has to sign in again',
      'The sessions could not be written: a restart of Wisp forgets what changed',
    ],
  });
});

const OTHER_PASSWORD = 'other-password';

/** Run `act` while Wisp is about to put its next write of `file` in place, which waits for it. */
async function beforeItsWrite(file, write, act) {
  const { rename } = fs.promises;
  let arrived;
  let release;
  const arrival = new Promise((resolve) => { arrived = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const held = mock.method(fs.promises, 'rename', async (from, to) => {
    if (to === file) {
      arrived();
      await gate;
    }
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    const writing = write();
    await arrival;
    const result = await act();
    release();
    return [await writing, result];
  } finally {
    release(); // a failed `act` too: the next write of Wisp's waits for this one
    held.mock.restore();
    syncBuiltinESMExports();
  }
}

async function changePassword({ headers }) {
  const res = await app.inject({
    method: 'POST', url: '/api/auth/change-password', headers, payload: { currentPassword: PASSWORD, newPassword: OTHER_PASSWORD },
  });
  assert.equal(res.statusCode, 204);
  return sessionOf(res);
}

/** `renewed` is the one session there is, in Wisp and in the file. */
async function assertOnlySession(renewed) {
  assert.equal((await read(renewed)).statusCode, 200);
  assert.deepEqual(storedSessions().map((s) => s.tokenHash), [createHash('sha256').update(renewed.token).digest('hex')]);
}

async function restorePassword() {
  const { setPassword } = await import('../lib/password.js');
  await setPassword(PASSWORD);
}

test('a session whose use is recorded while the password changes ends with the others', async (t) => {
  t.after(restorePassword);
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    const session = await signIn();
    mock.timers.tick(HOUR_MS);
    const changing = await signIn();
    const [renewed, used] = await beforeItsWrite(passwordPath, () => changePassword(changing), () => read(session));
    assert.equal(sessionOf(used).token, session.token); // its use was recorded
    await assertRefused(session);
    await assertOnlySession(renewed);
  } finally {
    mock.timers.reset();
  }
});

test('a sign-in with the old password while it changes gives no session under the new one', async (t) => {
  t.after(restorePassword);
  const changing = await signIn();
  const [renewed, session] = await beforeItsWrite(passwordPath, () => changePassword(changing), () => signIn());
  await assertRefused(session);
  await assertOnlySession(renewed);
});

test('a sign-in whose session is being written as the password changes gives none under the new one', async (t) => {
  t.after(restorePassword);
  const { setPassword } = await import('../lib/password.js');
  await signIn();
  const [session] = await beforeItsWrite(sessionsPath, () => signIn(), () => setPassword(OTHER_PASSWORD));
  await assertRefused(session);
  await assertOnlySession(await signIn(OTHER_PASSWORD));
});
