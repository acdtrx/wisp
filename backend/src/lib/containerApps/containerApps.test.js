/*
 * An app config save on a stand-in containerManager (node --test
 * --experimental-test-module-mocks), and the Caddy app's own module: when a save
 * reloads a running container and when it leaves everything to the restart
 * (docs/specs/CUSTOM-APPS.md, Live reload), and what the Caddy app derives
 * with and without the host's certificate.
 */
import { beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';

import { errorBody } from '../appErrors.js';

/** The stand-in container: its record, its task, its files and what was run in it. */
let box;

function restartSignature(config) {
  return JSON.stringify({ env: config.env ?? {}, mounts: config.mounts ?? [], devices: config.devices ?? [] });
}

// The real facade's validators and the like, with every call the save makes stood in.
const realManager = await import('../containerManager/index.js');
mock.module(new URL('../containerManager/index.js', import.meta.url).href, {
  exports: {
    ...realManager,
    getContainerConfig: async () => structuredClone(box.config),
    getTaskState: async () => (box.running ? { status: 'RUNNING', pid: 1 } : null),
    isTaskOn: (task) => !!task,
    updateContainerConfig: async (_name, changes) => {
      const before = restartSignature(box.config);
      const env = { ...box.config.env };
      for (const [k, v] of Object.entries(changes.envPatch ?? {})) {
        if (v === null) delete env[k];
        else env[k] = v;
      }
      box.config = {
        ...box.config,
        env,
        mounts: changes.mounts ?? box.config.mounts,
        devices: changes.devices ?? box.config.devices,
        metadata: 'metadata' in changes ? changes.metadata : box.config.metadata,
      };
      const requiresRestart = box.running && restartSignature(box.config) !== before;
      if (requiresRestart) box.config.pendingRestart = { since: 'persist' };
      return { removedMounts: [], requiresRestart };
    },
    setContainerPendingRestart: async (_name, value) => {
      box.flagWrites += 1;
      if (value === true) box.config.pendingRestart = { since: 'set' };
      else if (value && value.since) box.config.pendingRestart = value;
      else delete box.config.pendingRestart;
    },
    putMountFileTextContent: async (_name, mount, content, options) => {
      box.files[mount] = { content, mode: options?.mode ?? null };
    },
    getMountFileTextContent: async (_name, mount) => {
      if (!box.files[mount]) throw Object.assign(new Error('No file on disk'), { code: 'CONTAINER_MOUNT_SOURCE_MISSING' });
      return { content: box.files[mount].content };
    },
    getMountFileSize: async (_name, mount) => box.files[mount]?.content.length ?? null,
    getMountFileMode: async (_name, mount) => (box.files[mount] ? box.files[mount].mode ?? 0o644 : null),
    execCommandInContainer: async (_name, cmd) => {
      box.execs.push(cmd);
      return box.reloadAnswer;
    },
    deleteRemovedMountData: async () => {},
    createContainer: async () => ({ name: 'caddy' }),
    deleteContainer: async () => {},
    updateContainerMount: async (_name, mount, changes) => {
      box.config.mounts = box.config.mounts.map((m) => {
        if (m.name !== mount) return m;
        // Un-marking a secret empties its file and gives it the plain mode back.
        if (m.secret && changes.secret === false) box.files[mount] = { content: '', mode: 0o644 };
        return { ...m, ...changes };
      });
      return { requiresRestart: false };
    },
  },
});

const {
  APP_REGISTRY, applyAppConfig, appPublishedLinks, assertDevicesNotAppManaged, assertMountContentReadable, eject, maskContainerConfigSecrets,
} = await import('./index.js');
const { editContainerConfig, editContainerMountRow } = await import('../containerOperations.js');
const { caddyAppModule } = await import('./caddy.js');

const CERT = {
  domain: 'home.example.com',
  chain: '-----BEGIN CERTIFICATE-----\nleaf\n-----END CERTIFICATE-----\n',
  key: '-----BEGIN PRIVATE KEY-----\nk\n-----END PRIVATE KEY-----\n',
};
const HOSTS = [{ subdomain: 'ha', target: '192.0.2.5:8123' }];

/** A running Caddy container whose files are those of `certificate`. */
function caddyBox({ certificate = null, pendingRestart = null } = {}) {
  const derived = caddyAppModule.generateDerivedConfig({ hosts: HOSTS }, { certificate });
  const config = { name: 'caddy', env: {}, mounts: derived.mounts, metadata: { app: 'caddy-reverse-proxy', appConfig: { hosts: HOSTS } } };
  if (pendingRestart) config.pendingRestart = pendingRestart;
  const files = Object.fromEntries(Object.entries(derived.mountContents).map(([k, v]) => [k, { content: v, mode: null }]));
  return { config, running: true, files, execs: [], flagWrites: 0, reloadAnswer: { exitCode: 0, stdout: '', stderr: '' } };
}

beforeEach(() => {
  box = caddyBox();
});

test('a running container whose files change only in content is reloaded, the certificate delivered', async () => {
  const result = await applyAppConfig('caddy', { hosts: HOSTS }, { certificate: CERT });
  assert.deepEqual(result, { requiresRestart: false, reloaded: true });
  assert.deepEqual(box.execs, [['caddy', 'reload', '--config', '/etc/caddy/Caddyfile', '--force']]);
  assert.equal(box.files['tls-cert'].content, CERT.chain);
  assert.equal(box.files['tls-key'].content, CERT.key);
  assert.equal(box.files['tls-key'].mode, 0o600, 'the key is a secret file');
  assert.match(box.files.Caddyfile.content, /^\*\.home\.example\.com \{$/m);
  assert.equal(box.config.pendingRestart, undefined);
});

test('a save that changes the mount layout is not reloaded: stored, flagged, applied by the restart', async () => {
  // A container made before the host's certificate: no tls- mounts, and the token in its env.
  box.config.mounts = box.config.mounts.filter((m) => !m.name.startsWith('tls-'));
  const result = await applyAppConfig('caddy', { hosts: HOSTS }, { certificate: CERT });
  assert.deepEqual(result, { requiresRestart: true });
  assert.deepEqual(box.execs, [], 'no reload');
  assert.ok(box.config.pendingRestart, 'flagged restart required');
  assert.deepEqual(box.config.mounts.map((m) => m.name), ['Caddyfile', 'tls-cert', 'tls-key', 'caddy-data', 'caddy-config']);
  assert.equal(box.files['tls-cert'].content, CERT.chain, 'the files are written for the restart');
});

test('a save that changes the env is not reloaded either', async () => {
  box.config.env = { CLOUDFLARE_API_TOKEN: { value: 'old', secret: true } };
  const result = await applyAppConfig('caddy', { hosts: HOSTS }, { certificate: CERT });
  assert.deepEqual(result, { requiresRestart: true });
  assert.deepEqual(box.execs, []);
  assert.deepEqual(box.config.env, {});
  assert.ok(box.config.pendingRestart);
});

test('a content-only save on a container already flagged restart required is not reloaded, and its flag stays as it was', async () => {
  box = caddyBox({ pendingRestart: { since: '2026-11-25T10:00:00.000Z' } });
  const result = await applyAppConfig('caddy', { hosts: HOSTS }, { certificate: CERT });
  assert.deepEqual(result, { requiresRestart: true });
  assert.deepEqual(box.execs, [], 'no reload');
  assert.deepEqual(box.config.pendingRestart, { since: '2026-11-25T10:00:00.000Z' });
  assert.equal(box.flagWrites, 0);
  assert.equal(box.files['tls-key'].content, CERT.key);
});

test('a refused reload rolls the files back', async () => {
  box.reloadAnswer = { exitCode: 1, stdout: '', stderr: 'Error: loading certificate: bad' };
  await assert.rejects(applyAppConfig('caddy', { hosts: HOSTS }, { certificate: CERT }), { code: 'APP_RELOAD_FAILED' });
  assert.equal(box.files['tls-cert'].content, '');
});

/** The Tiny Samba config with one user per `[name, password]`. */
const sambaConfig = (users) => ({
  server: { workgroup: 'WORKGROUP', netbiosName: 'NAS', dataUid: 1000, minProtocol: 'SMB2' },
  users: users.map(([name, password]) => ({ name, password })),
  shares: [],
});

/** A save the running app refuses, printing `output`: what the save fails with. */
async function refusedWith(app, appConfig, output, options) {
  box.reloadAnswer = { exitCode: 1, stdout: '', stderr: output };
  let refusal;
  await assert.rejects(applyAppConfig(app, appConfig, options), (err) => { refusal = err; return err.code === 'APP_RELOAD_FAILED'; });
  return refusal;
}

test('a refused reload says what the app said, with no secret of the old config or of the new one', async () => {
  box = { config: { name: 'tiny-samba', env: {}, mounts: [], metadata: { app: 'tiny-samba', appConfig: {} } }, running: false, files: {}, execs: [], flagWrites: 0 };
  await applyAppConfig('tiny-samba', sambaConfig([['ana', 'old-pa"ss'], ['bob', 'abc']]));
  box.running = true;
  box.config.env = { SMB_TOKEN: { value: 'env-token-1', secret: true }, MODE: { value: 'verbose', secret: false } };
  // Unchanged by the save, so that it reloads.
  const derive = APP_REGISTRY['tiny-samba'].module.generateDerivedConfig;
  mock.method(APP_REGISTRY['tiny-samba'].module, 'generateDerivedConfig', (c) => ({ ...derive(c), env: box.config.env }));
  const refusal = await refusedWith('tiny-samba', sambaConfig([['ana', 'new-pass-1'], ['bob', 'abc']]), [
    'Error: user ana: new-pass-1 refused, was old-pa"ss (verbose, token env-token-1)',
    '{"level":"error","msg":"line \\"ana\\": old-pa\\"ss"}',
    'Error: workgroup abc',
  ].join('\n'));
  mock.restoreAll();
  for (const text of [refusal.raw, errorBody(refusal).detail]) {
    assert.doesNotMatch(text, /new-pass-1|old-pa|env-token-1/);
    assert.match(text, /Error: user ana: <secret> refused, was <secret> \(verbose, token <secret>\)/);
    assert.match(text, /workgroup abc/, 'a value of a few characters is left: it is as likely a word');
  }
});

test('a secret file the app prints is masked before its output is cut to length', async () => {
  box = caddyBox({ certificate: CERT });
  const key = `-----BEGIN PRIVATE KEY-----\n${Array.from({ length: 30 }, (_, i) => `${i}`.padStart(64, 'k')).join('\n')}\n-----END PRIVATE KEY-----\n`;
  const refusal = await refusedWith('caddy', { hosts: HOSTS }, `cannot parse: ${key}${'x'.repeat(200)} kept`, { certificate: { ...CERT, key } });
  assert.doesNotMatch(refusal.raw, /kkk/);
  assert.match(refusal.raw, /^cannot parse: <secret>.* kept$/s);
});

/** A running container of an app with no reload command, as its last save left it. */
async function savedBox(app, appConfig) {
  box = { config: { name: app, env: {}, mounts: [], metadata: { app, appConfig } }, running: false, files: {}, execs: [], flagWrites: 0 };
  await applyAppConfig(app, appConfig);
  box.running = true;
}

const ZOT_CONFIG = { users: [{ username: 'ana', password: 'first' }], externalUrl: 'https://zot.example.com' };
/** The users as the page sends them back: no password, the stored hash kept. */
const ZOT_UNCHANGED = { users: [{ username: 'ana' }], externalUrl: 'https://zot.example.com' };

test('an unchanged save of an app with no reload command asks for no restart', async () => {
  await savedBox('zot-registry', ZOT_CONFIG);
  assert.deepEqual(await applyAppConfig('zot-registry', ZOT_UNCHANGED), { requiresRestart: false });
  await savedBox('jellyfin', { publishedUrl: 'http://j.local:8096' });
  assert.deepEqual(await applyAppConfig('jellyfin', { publishedUrl: 'http://j.local:8096' }), { requiresRestart: false });
  assert.equal(box.config.pendingRestart, undefined);
  assert.equal(box.flagWrites, 0);
});

test('without a reload command, a changed file, a file that was missing, an env or a mount change asks for a restart', async () => {
  await savedBox('zot-registry', ZOT_CONFIG);
  assert.deepEqual(await applyAppConfig('zot-registry', { ...ZOT_UNCHANGED, externalUrl: 'https://other.example.com' }), { requiresRestart: true });
  assert.ok(box.config.pendingRestart, 'the file content');

  await savedBox('zot-registry', ZOT_CONFIG);
  delete box.files.htpasswd;
  assert.deepEqual(await applyAppConfig('zot-registry', ZOT_UNCHANGED), { requiresRestart: true });
  assert.ok(box.config.pendingRestart, 'the missing file');

  await savedBox('zot-registry', ZOT_CONFIG);
  assert.deepEqual(await applyAppConfig('zot-registry', { ...ZOT_UNCHANGED, users: [] }), { requiresRestart: true });
  assert.ok(box.config.pendingRestart, 'the mount');

  await savedBox('jellyfin', { publishedUrl: 'http://j.local:8096' });
  assert.deepEqual(await applyAppConfig('jellyfin', { publishedUrl: 'http://other.local:8096' }), { requiresRestart: true });
  assert.ok(box.config.pendingRestart, 'the env');
});

test('an unchanged save keeps a restart already asked for', async () => {
  await savedBox('jellyfin', {});
  box.config.pendingRestart = { since: '2026-11-25T10:00:00.000Z' };
  assert.deepEqual(await applyAppConfig('jellyfin', {}), { requiresRestart: true });
  assert.deepEqual(box.config.pendingRestart, { since: '2026-11-25T10:00:00.000Z' });
});

test('a stopped container is stored, with no reload and no flag', async () => {
  box.running = false;
  assert.deepEqual(await applyAppConfig('caddy', { hosts: HOSTS }, { certificate: CERT }), { requiresRestart: false });
  assert.deepEqual(box.execs, []);
});

test('devices are refused on an app that derives them, and on no other container', () => {
  const refused = Object.keys(APP_REGISTRY).filter((app) => {
    try { assertDevicesNotAppManaged({ metadata: { app } }); } catch (err) { return err.code === 'APP_CONFIG_ONLY'; }
    return false;
  });
  assert.deepEqual(refused, ['jellyfin']);
  assert.doesNotThrow(() => assertDevicesNotAppManaged({ metadata: {} }));
  assert.doesNotThrow(() => assertDevicesNotAppManaged({ metadata: { app: 'no-such-app' } }));
});

/** A stopped container of an app this Wisp does not have, its secret file written as every app's is. */
function unknownAppBox() {
  return {
    config: {
      name: 'box',
      env: { TOKEN: { value: 'env-secret', secret: true }, MODE: { value: 'fast' } },
      mounts: [
        { type: 'file', name: 'passwords', containerPath: '/etc/passwords' },
        { type: 'file', name: 'settings', containerPath: '/etc/settings' },
      ],
      metadata: { app: 'no-such-app', appConfig: { users: [{ name: 'ana', password: 'app-secret' }] } },
    },
    running: false,
    files: { passwords: { content: 'file-secret', mode: 0o600 }, settings: { content: 'color: blue', mode: null } },
    execs: [],
    flagWrites: 0,
  };
}

test("an unknown app's container shows no app config, and its secret files stay write-only", async () => {
  box = unknownAppBox();
  const shown = await maskContainerConfigSecrets(box.config);
  assert.deepEqual(shown.metadata, { app: 'no-such-app' });
  assert.doesNotMatch(JSON.stringify(shown), /app-secret|env-secret/);
  assert.deepEqual(shown.mounts.map((m) => [m.name, m.secret, m.isSet]), [['passwords', true, true], ['settings', undefined, undefined]]);
  await assert.rejects(async () => assertMountContentReadable(box.config, 'passwords'), { code: 'CONTAINER_MOUNT_SECRET' });
  await assertMountContentReadable(box.config, 'settings');
});

test("an unknown app's container has its env and its mounts edited, as a plain one", async () => {
  box = unknownAppBox();
  await editContainerConfig({ name: 'box', changes: { envPatch: { MODE: { value: 'slow' } } }, log: console });
  assert.deepEqual(box.config.env.MODE, { value: 'slow' });
  const mounts = [...box.config.mounts.map((m) => ({ ...m, secret: m.name === 'passwords' })), { type: 'directory', name: 'data', containerPath: '/data' }];
  await editContainerConfig({ name: 'box', changes: { mounts }, log: console });
  assert.deepEqual(box.config.mounts.map((m) => m.name), ['passwords', 'settings', 'data']);
});

test("an unknown app's secret file is un-marked as any is: emptied, then readable", async () => {
  box = unknownAppBox();
  await editContainerMountRow('box', 'passwords', { secret: false });
  assert.equal(box.files.passwords.content, '');
  await assertMountContentReadable(box.config, 'passwords');
});

test("an unknown app's ejected container keeps its secret files secret", async () => {
  box = unknownAppBox();
  await eject('box');
  assert.equal(box.config.metadata, null);
  assert.deepEqual(box.config.mounts.map((m) => m.secret), [true, undefined]);
});

test('an app that derives devices says so', async () => {
  for (const [app, { module }] of Object.entries(APP_REGISTRY)) {
    const appConfig = module.getDefaultAppConfig({ containerName: 'c' });
    const derived = await module.generateDerivedConfig(appConfig, {});
    assert.equal(Array.isArray(derived.devices), module.derivesDevices === true, app);
  }
});

test('the Caddy app: hosts only; without a certificate no site and empty tls- files, always mounted', () => {
  assert.deepEqual(caddyAppModule.getDefaultAppConfig(), { hosts: [] });
  assert.throws(() => caddyAppModule.validateAppConfig({ hosts: [], domain: 'example.com' }), { code: 'INVALID_APP_CONFIG' });
  assert.throws(() => caddyAppModule.validateAppConfig({ hosts: [{ subdomain: 'a', target: 'x}' }] }), { code: 'INVALID_APP_CONFIG' });
  assert.deepEqual(caddyAppModule.validateAppConfig({ hosts: [{ subdomain: ' HA ', target: ' 192.0.2.5 ' }] }), { hosts: [{ subdomain: 'ha', target: '192.0.2.5' }] });

  const none = caddyAppModule.generateDerivedConfig({ hosts: HOSTS });
  assert.deepEqual(none.env, {});
  assert.deepEqual(none.mounts.map((m) => [m.name, m.containerPath]), [
    ['Caddyfile', '/etc/caddy/Caddyfile'],
    ['tls-cert', '/etc/caddy/tls/fullchain.pem'],
    ['tls-key', '/etc/caddy/tls/key.pem'],
    ['caddy-data', '/data'],
    ['caddy-config', '/config'],
  ]);
  assert.equal(none.mountContents['tls-cert'], '');
  assert.equal(none.mountContents['tls-key'], '');
  assert.doesNotMatch(none.mountContents.Caddyfile, /\*\./);
  assert.match(none.mountContents.Caddyfile, /level ERROR/);

  const withCert = caddyAppModule.generateDerivedConfig({ hosts: HOSTS }, { certificate: CERT });
  assert.deepEqual(withCert.mounts, none.mounts, 'the certificate changes contents, never the layout');
  const caddyfile = withCert.mountContents.Caddyfile;
  assert.match(caddyfile, /tls \/etc\/caddy\/tls\/fullchain\.pem \/etc\/caddy\/tls\/key\.pem/);
  assert.match(caddyfile, /@ha host ha\.home\.example\.com/);
  assert.match(caddyfile, /reverse_proxy 192\.0\.2\.5:8123/);
  assert.match(caddyfile, /respond "No matching host" 404/);
  assert.deepEqual(caddyAppModule.getSecretMountNames({ hosts: HOSTS }), ['tls-key']);
});

test("the Caddy app's links are under the certificate's domain, and none while Wisp holds none", () => {
  const config = { metadata: { app: 'caddy-reverse-proxy', appConfig: { hosts: HOSTS } } };
  assert.deepEqual(appPublishedLinks(config, { certificate: { domain: 'home.example.com' } }), [
    { url: 'https://ha.home.example.com', target: '192.0.2.5:8123' },
  ]);
  assert.deepEqual(appPublishedLinks(config, { certificate: null }), []);
});
