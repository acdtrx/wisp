/*
 * The SSO routes of the real app (built without listening, as in app.test.js),
 * SSO enabled against a stub issuer on 127.0.0.1. Only a GET completes a login:
 * Fastify answers a HEAD on a GET route by running the GET handler, so without
 * this a HEAD on the callback would consume the state and set the session
 * cookies. A login's session ends at its sign-out.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

import Fastify from 'fastify';

const CLIENT_ID = 'wisp-client';
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };

/** The nonce of the login the stub's token endpoint answers for. */
let nonce;
let issuer;

function signIdToken(claims) {
  const enc = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const input = `${enc({ alg: 'RS256', typ: 'JWT', kid: 'k1' })}.${enc(claims)}`;
  return `${input}.${sign('sha256', Buffer.from(input), privateKey).toString('base64url')}`;
}

const stub = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    const json = (body) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/.well-known/openid-configuration') {
      json({
        issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`,
      });
    } else if (req.url === '/jwks') {
      json({ keys: [jwk] });
    } else if (req.url === '/token') {
      const now = Math.floor(Date.now() / 1000);
      json({ id_token: signIdToken({ iss: issuer, aud: CLIENT_ID, sub: 'user-1', nonce, iat: now, exp: now + 300 }) });
    } else {
      res.writeHead(404);
      res.end();
    }
  });
});
await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
issuer = `http://127.0.0.1:${stub.address().port}`;

const dir = mkdtempSync(path.join(tmpdir(), 'wisp-oidc-test-'));
writeFileSync(path.join(dir, 'wisp-config.json'), JSON.stringify({
  oidc: { enabled: true, issuer, clientId: CLIENT_ID, clientSecret: 'wisp-secret' },
}));
// config.js reads the path when it loads: set it before the app is imported.
process.env.WISP_CONFIG_PATH = path.join(dir, 'wisp-config.json');

let app;

before(async () => {
  const { setPassword } = await import('../lib/password.js');
  await setPassword('test-login-password');
  const { buildApp } = await import('../app.js');
  ({ app } = await buildApp(Fastify({ logger: { level: 'silent' } }).log));
});

after(async () => {
  await app?.close();
  stub.closeAllConnections();
  await new Promise((resolve) => stub.close(resolve));
  rmSync(dir, { recursive: true, force: true });
});

/** Start a login at the stub issuer; the callback URL the provider would send the browser to. */
async function startLogin() {
  const start = await app.inject({ method: 'GET', url: '/api/auth/oidc/login' });
  assert.equal(start.statusCode, 302);
  const authorize = new URL(start.headers.location);
  assert.equal(`${authorize.origin}${authorize.pathname}`, `${issuer}/authorize`);
  nonce = authorize.searchParams.get('nonce');
  return `/api/auth/oidc/callback?code=code-1&state=${encodeURIComponent(authorize.searchParams.get('state'))}`;
}

test('a HEAD on the SSO routes is no route: it neither starts nor completes a login', async () => {
  const headLogin = await app.inject({ method: 'HEAD', url: '/api/auth/oidc/login' });
  assert.equal(headLogin.statusCode, 404);
  assert.equal(headLogin.headers.location, undefined);

  const callback = await startLogin();
  const head = await app.inject({ method: 'HEAD', url: callback });
  assert.equal(head.statusCode, 404);
  assert.equal(head.headers['set-cookie'], undefined);

  // The state is still unused: the GET completes the login.
  const get = await app.inject({ method: 'GET', url: callback });
  assert.equal(get.statusCode, 302);
  assert.equal(get.headers.location, '/');
  assert.ok(get.cookies.some((c) => c.name === 'wisp_session' && c.value));
});

/** Sign in through the stub issuer: the headers a browser sends with a write. */
async function signIn() {
  const res = await app.inject({ method: 'GET', url: await startLogin() });
  const { wisp_session: session, wisp_csrf: csrf } = Object.fromEntries(res.cookies.map((c) => [c.name, c.value]));
  return { cookie: `wisp_session=${session}; wisp_csrf=${csrf}`, 'x-csrf-token': csrf };
}

const read = (headers) => app.inject({ method: 'GET', url: '/api/settings', headers });

async function assertRefused(headers) {
  const res = await read(headers);
  assert.equal(res.statusCode, 401);
  assert.equal(res.json().error, 'AUTH_INVALID');
}

test('a sign-out ends the session of a single sign-on login, and not another login\'s', async () => {
  const [ended, other] = [await signIn(), await signIn()];
  assert.equal((await read(ended)).statusCode, 200);

  const signedOut = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: ended });
  assert.equal(signedOut.statusCode, 204);
  await assertRefused(ended);
  assert.equal((await read(other)).statusCode, 200);
});

test('a change of the password ends the session of a single sign-on login, and the next login works', async () => {
  const session = await signIn();
  assert.equal((await read(session)).statusCode, 200);
  const { setPassword } = await import('../lib/password.js');
  await setPassword('another-password');
  await assertRefused(session);
  assert.equal((await read(await signIn())).statusCode, 200);
});

// Last: it takes the password away.
test('with no password set a single sign-on login ends on the login page, signed out', async () => {
  rmSync(path.join(dir, 'wisp-password'));
  const { loadPassword } = await import('../lib/password.js');
  loadPassword(); // as a start does
  const res = await app.inject({ method: 'GET', url: await startLogin() });
  assert.equal(res.statusCode, 302);
  assert.equal(res.headers.location, '/login?sso=error');
  assert.equal(res.headers['set-cookie'], undefined);
});
