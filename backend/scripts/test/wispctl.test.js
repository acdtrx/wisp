/*
 * `wispctl password` (docs/specs/AUTH.md, The password) from a copy of this
 * tree's scripts, in an install folder of its own. sudo, systemctl and journalctl
 * are stand-ins that record their calls, ahead of the system's on PATH.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPTS = fileURLToPath(new URL('../../../scripts/', import.meta.url));
const root = mkdtempSync(path.join(tmpdir(), 'wisp-wispctl-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

const bin = path.join(root, 'bin');
const calls = path.join(root, 'calls');
mkdirSync(bin);
for (const name of ['sudo', 'systemctl', 'journalctl']) {
  writeFileSync(path.join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${calls}'\n`, { mode: 0o755 });
}

/** A new install folder, with a way to run one of its scripts. */
function install(name) {
  const dir = path.join(root, name);
  cpSync(path.join(SCRIPTS, 'linux'), path.join(dir, 'scripts/linux'), { recursive: true });
  cpSync(path.join(SCRIPTS, 'wispctl.sh'), path.join(dir, 'scripts/wispctl.sh'));
  const run = (script, args, input) => {
    const { status, stdout, stderr } = spawnSync('bash', [path.join(dir, 'scripts', script), ...args], {
      encoding: 'utf8', input, timeout: 8000, env: { PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin` },
    });
    assert.equal(status, 0, stderr);
    return stdout;
  };
  const file = path.join(dir, 'config/wisp-password');
  return { dir, run, stored: () => (existsSync(file) ? readFileSync(file, 'utf8') : null) };
}

const HASH = /^scrypt:[0-9a-f]{32}:[0-9a-f]{128}\n$/;

test('wispctl password says to restart Wisp when it wrote a password, and only then, and restarts nothing', () => {
  const { dir, run, stored } = install('wispctl');
  const assertSaysRestart = (stdout) => {
    assert.match(stdout, /RESTART NEEDED: the new password holds from Wisp's next start/);
    assert.ok(stdout.includes(`${dir}/scripts/wispctl.sh svc restart`), stdout);
  };
  assertSaysRestart(run('wispctl.sh', ['password'], 'password-1\npassword-1\n'));
  const first = stored();
  assert.match(first, HASH);

  assert.doesNotMatch(run('wispctl.sh', ['password'], 'password-2\npassword-2\n'), /restart/i);
  assert.equal(stored(), first);

  assertSaysRestart(run('wispctl.sh', ['password', '--force'], 'password-2\npassword-2\n'));
  assert.match(stored(), HASH);
  assert.notEqual(stored(), first);
  assert.ok(!existsSync(calls));
});

test('the password step refuses an install folder of another user, and writes nothing there', { skip: process.getuid() === 0 }, () => {
  const { dir } = install('owner');
  // The system's root folder is nobody's but root's.
  const { status, stdout, stderr } = spawnSync('bash', [path.join(dir, 'scripts/linux/setup/password.sh'), '/', '--force'], {
    encoding: 'utf8', input: 'password-1\npassword-1\n', timeout: 8000, env: { PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin` },
  });
  assert.equal(status, 1, stdout);
  assert.match(stderr, /belongs to another user\. Run this as the user Wisp runs as, without sudo/);
  assert.ok(!existsSync('/config'));
});

test('the installer\'s password step says nothing of a restart', () => {
  const { dir, run, stored } = install('installer');
  assert.doesNotMatch(run('linux/setup/password.sh', [dir, '--stdin'], 'password-1\n'), /restart/i);
  assert.match(stored(), HASH);
  assert.ok(!existsSync(calls));
});
