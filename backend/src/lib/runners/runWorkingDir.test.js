/*
 * The image's working directory inside a run's folder (docs/specs/RUNNERS.md,
 * Folders): in which folder it is, what is made of it, and what the start sent
 * that is refused.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { makeWorkingDir, workingDirPlace } from './runWorkingDir.js';

const root = mkdtempSync(path.join(tmpdir(), 'wisp-working-dir-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

const FOLDERS = [{ name: 'work', containerPath: '/work' }, { name: 'project', containerPath: '/workspace/project' }];

let count = 0;
/** A run's folders, empty: the directory of each by its name. */
function runFolders() {
  const at = path.join(root, `run${(count += 1)}`);
  for (const f of FOLDERS) mkdirSync(path.join(at, f.name), { recursive: true });
  return (name) => path.join(at, name);
}

const permissions = (target) => lstatSync(target).mode & 0o7777;

test('the working directory is in the folder whose path it is under, by whole segments', () => {
  assert.deepEqual(workingDirPlace(FOLDERS, '/work/app'), { folder: 'work', segments: ['app'] });
  assert.deepEqual(workingDirPlace(FOLDERS, '/workspace/project/a/b/'), { folder: 'project', segments: ['a', 'b'] });
  for (const none of ['/', '/work', '/work/', '/workspace', '/workspace/other', '/working/app', '/etc', 'work/app']) {
    assert.equal(workingDirPlace(FOLDERS, none), null, none);
  }
});

test('what is missing of it is made, and nothing else', async () => {
  const dirOf = runFolders();
  await makeWorkingDir(FOLDERS, '/workspace/project/a/b', dirOf);
  assert.ok(lstatSync(path.join(dirOf('project'), 'a', 'b')).isDirectory());
  assert.equal(statSync(path.join(dirOf('project'), 'a')).uid, process.getuid());
  assert.deepEqual(readdirSync(dirOf('work')), []);
  // Again, as for the next address of the pool: it is there, and is left.
  await makeWorkingDir(FOLDERS, '/workspace/project/a/b', dirOf);

  const untouched = runFolders();
  for (const workingDir of ['/', '/work', '/workspace', '/srv/app']) await makeWorkingDir(FOLDERS, workingDir, untouched);
  assert.deepEqual([...readdirSync(untouched('work')), ...readdirSync(untouched('project'))], []);
});

test('a folder the start sent is left as it is; a read-only one takes the directory and stays read-only', async () => {
  const dirOf = runFolders();
  const app = path.join(dirOf('work'), 'app');
  mkdirSync(app);
  writeFileSync(path.join(app, 'sent'), 'x');
  chmodSync(app, 0o750);
  await makeWorkingDir(FOLDERS, '/work/app', dirOf);
  assert.equal(permissions(app), 0o750);
  assert.deepEqual(readdirSync(app), ['sent']);

  chmodSync(app, 0o555);
  await makeWorkingDir(FOLDERS, '/work/app/deep/er', dirOf);
  assert.equal(permissions(app), 0o555);
  assert.ok(lstatSync(path.join(app, 'deep', 'er')).isDirectory());
  chmodSync(app, 0o755); // so that the test's own files can be removed
});

test('a file or a symbolic link at it, or on the way to it, is refused, and nothing is made where a link points', async () => {
  const elsewhere = path.join(root, 'elsewhere');
  mkdirSync(elsewhere);
  const put = {
    'a file': (target) => writeFileSync(target, 'x'),
    'a symbolic link': (target) => symlinkSync(elsewhere, target),
  };
  for (const [kind, make] of Object.entries(put)) {
    for (const workingDir of ['/work/app', '/work/app/deep']) {
      const dirOf = runFolders();
      make(path.join(dirOf('work'), 'app'));
      await assert.rejects(makeWorkingDir(FOLDERS, workingDir, dirOf), (err) => {
        assert.equal(err.code, 'RUNNER_INPUT_UNSAFE');
        assert.ok(err.message.includes(`${kind} at "work/app"`), err.message);
        return true;
      });
    }
  }
  assert.deepEqual(readdirSync(elsewhere), []);
});

test('a folder the start sent that its owner cannot enter, at it or on the way to it, is refused', async () => {
  for (const mode of [0o600, 0o444, 0o000]) {
    for (const workingDir of ['/work/app', '/work/app/deep']) {
      const dirOf = runFolders();
      const app = path.join(dirOf('work'), 'app');
      mkdirSync(app);
      chmodSync(app, mode);
      await assert.rejects(makeWorkingDir(FOLDERS, workingDir, dirOf), (err) => {
        assert.equal(err.code, 'RUNNER_INPUT_UNSAFE');
        assert.ok(err.message.includes(`a folder at "work/app" that its owner cannot enter (mode ${mode.toString(8).padStart(4, '0')})`), err.message);
        return true;
      });
      chmodSync(app, 0o755); // so that the test's own files can be removed
      assert.deepEqual(readdirSync(app), [], 'nothing was made in it');
    }
  }
  const dirOf = runFolders();
  chmodSync(dirOf('work'), 0o600);
  await assert.rejects(makeWorkingDir(FOLDERS, '/work/app', dirOf), { code: 'RUNNER_INPUT_UNSAFE' });
  chmodSync(dirOf('work'), 0o755);
});
