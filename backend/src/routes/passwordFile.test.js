/*
 * config/wisp-password is read when Wisp starts and by no request
 * (docs/specs/AUTH.md, The password): what a change from the page and one from
 * `wispctl password` do to a running Wisp and to the next one, and a start with
 * a file that is broken or not there. The VM's VNC port is a local server.
 */
import { after, before, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import fs, { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

import Fastify from 'fastify';

const run = promisify(execFile);

/** An install folder each for the app and for every start of another one, under one folder. */
const root = mkdtempSync(path.join(tmpdir(), 'wisp-password-file-test-'));
function makeInstall(name) {
  const config = path.join(root, name, 'config');
  mkdirSync(config, { recursive: true });
  writeFileSync(path.join(config, 'wisp-config.json'), '{}');
  return config;
}
const config = makeInstall('wisp');
const passwordPath = path.join(config, 'wisp-password');
// config.js reads the path when it loads: set it before the app is imported.
process.env.WISP_CONFIG_PATH = path.join(config, 'wisp-config.json');

const vnc = createServer((socket) => {
  socket.on('error', () => { /* the console was closed under it */ });
  socket.resume();
});
await new Promise((resolve) => vnc.listen(0, '127.0.0.1', resolve));
const vmManager = await import('../lib/vmManager/index.js');
mock.module(new URL('../lib/vmManager/index.js', import.meta.url).href, {
  exports: { ...vmManager, getVNCPort: async () => vnc.address().port },
});

/** What `wispctl password --force` runs; its prompts read the password and its confirmation from stdin. */
async function writePasswordFromTheShell(password) {
  const script = new URL('../../../scripts/linux/setup/password.sh', import.meta.url).pathname;
  const writing = run('bash', [script, path.dirname(config), '--force'], { timeout: 8000 });
  writing.child.stdin.end(`${password}\n${password}\n`);
  await writing;
}

let app;

before(async () => {
  await writePasswordFromTheShell('password-1');
  const { loadPassword } = await import('../lib/password.js');
  loadPassword();
  const { buildApp } = await import('../app.js');
  ({ app } = await buildApp(Fastify({ logger: { level: 'silent' } }).log));
});

after(async () => {
  await app?.close();
  await new Promise((resolve) => vnc.close(resolve));
  rmSync(root, { recursive: true, force: true });
});

/** The headers a browser sends with the cookies of a response. */
function sessionOf(res) {
  const { wisp_session: token, wisp_csrf: csrf } = Object.fromEntries(res.cookies.map((c) => [c.name, c.value]));
  assert.ok(token && csrf);
  return { cookie: `wisp_session=${token}; wisp_csrf=${csrf}`, 'x-csrf-token': csrf };
}

const login = (password) => app.inject({ method: 'POST', url: '/api/auth/login', payload: { password } });

async function signIn(password) {
  const res = await login(password);
  assert.equal(res.statusCode, 200);
  return sessionOf(res);
}

const readStatus = async (headers) => (await app.inject({ method: 'GET', url: '/api/settings', headers })).statusCode;

const changePassword = (headers, currentPassword, newPassword) => app.inject({
  method: 'POST', url: '/api/auth/change-password', headers, payload: { currentPassword, newPassword },
});

/**
 * Wisp started again over the folder `dir`, in a process of its own: why it did
 * not start, or what it answers each session's read and a login with each password.
 */
async function startAgain(dir, { sessions = [], passwords = [] }) {
  const script = `
    import Fastify from 'fastify';
    import { loadPassword } from ${JSON.stringify(new URL('../lib/password.js', import.meta.url).href)};
    import { loadSessions } from ${JSON.stringify(new URL('../lib/sessions.js', import.meta.url).href)};
    import { buildApp } from ${JSON.stringify(new URL('../app.js', import.meta.url).href)};
    const { sessions, passwords } = JSON.parse(process.env.TEST_ASKS);
    const answer = (value) => process.stdout.write(JSON.stringify(value), () => process.exit(0));
    try {
      loadPassword();
      loadSessions();
      const { app } = await buildApp(Fastify({ logger: { level: 'silent' } }).log);
      const code = (res) => (res.statusCode === 200 ? 200 : res.json().error);
      const answers = { sessions: [], logins: [] };
      for (const headers of sessions) answers.sessions.push(code(await app.inject({ method: 'GET', url: '/api/settings', headers })));
      for (const password of passwords) answers.logins.push(code(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password } })));
      answer(answers);
    } catch (err) {
      answer({ failed: err.code ?? err.message });
    }
  `;
  const { stdout } = await run(process.execPath, ['--input-type=module', '-e', script], {
    cwd: import.meta.dirname,
    env: { ...process.env, WISP_CONFIG_PATH: path.join(dir, 'wisp-config.json'), TEST_ASKS: JSON.stringify({ sessions, passwords }) },
    timeout: 8000,
  });
  return JSON.parse(stdout);
}

/** Run `act`; the calls into `fs` that looked at or opened the password file meanwhile. */
async function looksAtThePasswordFile(act) {
  const looks = [];
  const spies = [[fs, ['existsSync', 'statSync', 'accessSync', 'openSync', 'readFileSync', 'stat', 'access', 'open', 'readFile', 'createReadStream']],
    [fs.promises, ['stat', 'access', 'open', 'readFile']]].flatMap(([module, names]) => names.map((name) => {
    const real = module[name];
    return mock.method(module, name, function look(file, ...args) {
      if (String(file) === passwordPath) looks.push(name);
      return real.call(this, file, ...args);
    });
  }));
  syncBuiltinESMExports();
  try {
    await act();
  } finally {
    for (const spy of spies) spy.mock.restore();
    syncBuiltinESMExports();
  }
  return looks;
}

test('a sign-in, a refused one, a request, a stream, a console and a password change read no password file', async () => {
  const looks = await looksAtThePasswordFile(async () => {
    const session = await signIn('password-1');
    assert.equal((await login('not-the-password')).statusCode, 401);
    assert.equal(await readStatus(session), 200);

    const stream = await app.inject({ method: 'GET', url: '/api/events', headers: session, payloadAsStream: true });
    assert.equal(stream.statusCode, 200);
    const body = stream.stream();
    body.on('error', () => { /* cut, not ended */ });
    body.resume();
    const connected = once(vnc, 'connection');
    const ws = await app.injectWS('/ws/console/web/vnc', { headers: { ...session, host: 'wisp.local', origin: 'http://wisp.local' } });
    await connected;

    const closed = [body, ws].map((end) => new Promise((resolve) => { end.once('close', resolve); }));
    assert.equal((await changePassword(session, 'password-1', 'password-2')).statusCode, 204);
    await Promise.all(closed);
  });
  assert.deepEqual(looks, []);

  // What the start does is seen.
  const { loadPassword } = await import('../lib/password.js');
  assert.deepEqual(await looksAtThePasswordFile(loadPassword), ['existsSync', 'readFileSync']);
});

test('a change from the page ends the other sessions, and the next start knows the new password and the session it gave', async () => {
  const [changing, other] = [await signIn('password-2'), await signIn('password-2')];
  const res = await changePassword(changing, 'password-2', 'password-3');
  assert.equal(res.statusCode, 204);
  const renewed = sessionOf(res);
  assert.deepEqual([await readStatus(renewed), await readStatus(changing), await readStatus(other)], [200, 401, 401]);

  assert.deepEqual(await startAgain(config, { sessions: [renewed, changing, other], passwords: ['password-3', 'password-2'] }), {
    sessions: [200, 'AUTH_INVALID', 'AUTH_INVALID'], logins: [200, 'LOGIN_FAILED'],
  });
});

test('of two changes at once the one that holds is the one the next start knows', async () => {
  const session = await signIn('password-3');
  // The first change's file is in place well before Wisp hears of it: room for the second.
  const { rename } = fs.promises;
  let renames = 0;
  const late = mock.method(fs.promises, 'rename', async (from, to) => {
    await rename(from, to);
    if (to === passwordPath && ++renames === 1) await sleep(200);
  });
  syncBuiltinESMExports();
  const answers = await Promise.all(['password-4', 'password-5'].map((next) => changePassword(session, 'password-3', next)));
  late.mock.restore();
  syncBuiltinESMExports();
  assert.deepEqual(answers.map((res) => res.statusCode), [204, 204]);
  const logins = [(await login('password-4')).statusCode, (await login('password-5')).statusCode];
  assert.deepEqual(logins.toSorted(), [200, 401]);
  const next = await startAgain(config, { passwords: ['password-4', 'password-5'] });
  assert.deepEqual(next.logins, logins.map((status) => (status === 200 ? 200 : 'LOGIN_FAILED')));

  const [held, kept] = logins[0] === 200 ? ['password-4', answers[0]] : ['password-5', answers[1]];
  assert.equal((await changePassword(sessionOf(kept), held, 'password-6')).statusCode, 204);
});

test('`wispctl password` changes nothing in a running Wisp; the next start knows its password and no earlier session', async () => {
  const before = await signIn('password-6');
  await writePasswordFromTheShell('password-7');

  assert.equal(await readStatus(before), 200);
  assert.equal((await login('password-7')).json().error, 'LOGIN_FAILED');
  const since = await signIn('password-6');
  assert.equal(await readStatus(since), 200);

  assert.deepEqual(await startAgain(config, { sessions: [before, since], passwords: ['password-7', 'password-6'] }), {
    sessions: ['AUTH_INVALID', 'AUTH_INVALID'], logins: [200, 'LOGIN_FAILED'],
  });
});

test('a password file that is broken or cannot be read stops the start', async () => {
  const cases = {
    plaintext: ['a-password', 'PASSWORD_FILE_UNSUPPORTED_FORMAT'],
    truncated: ['scrypt:00112233445566778899aabbccddeeff:0011', 'PASSWORD_FILE_UNSUPPORTED_FORMAT'],
    folder: [null, 'PASSWORD_FILE_UNREADABLE'],
  };
  await Promise.all(Object.entries(cases).map(async ([name, [text, failed]]) => {
    const dir = makeInstall(name);
    if (text === null) mkdirSync(path.join(dir, 'wisp-password'));
    else writeFileSync(path.join(dir, 'wisp-password'), text);
    assert.deepEqual(await startAgain(dir, {}), { failed }, name);
  }));
});

test('with no password file Wisp starts, a login is refused as a wrong password, and no session holds', async () => {
  const session = await signIn('password-6');
  const dir = makeInstall('none');
  fs.copyFileSync(path.join(config, 'sessions.json'), path.join(dir, 'sessions.json'));
  assert.deepEqual(await startAgain(dir, { sessions: [session], passwords: ['password-6'] }), {
    sessions: ['AUTH_INVALID'], logins: ['LOGIN_FAILED'],
  });
});
