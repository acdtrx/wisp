import { test } from 'node:test';
import assert from 'node:assert/strict';

import { countImagesInUse, groupImageVersions, imageUsersText, splitImageName, versionLabel } from './containerImages.js';

const DIGEST = `sha256:${'0123456789abcdef'.repeat(4)}`;

test('a name\'s repository is the name without its tag and digest; a registry\'s port is no tag', () => {
  const cases = [
    ['localhost/app:1', { repository: 'localhost/app', tag: '1', digest: null }],
    ['localhost/app', { repository: 'localhost/app', tag: null, digest: null }],
    [`ghcr.io/me/app@${DIGEST}`, { repository: 'ghcr.io/me/app', tag: null, digest: DIGEST }],
    [`ghcr.io/me/app:2@${DIGEST}`, { repository: 'ghcr.io/me/app', tag: '2', digest: DIGEST }],
    ['nas:5000/app:2', { repository: 'nas:5000/app', tag: '2', digest: null }],
    ['nas:5000/app', { repository: 'nas:5000/app', tag: null, digest: null }],
    [`nas:5000/app@${DIGEST}`, { repository: 'nas:5000/app', tag: null, digest: DIGEST }],
    [`nas:5000/app:2@${DIGEST}`, { repository: 'nas:5000/app', tag: '2', digest: DIGEST }],
    ['myapp:v1', { repository: 'myapp', tag: 'v1', digest: null }],
  ];
  for (const [name, parts] of cases) assert.deepEqual(splitImageName(name), parts, name);
});

test('a version is told by its tag, its digest, or both', () => {
  assert.equal(versionLabel('nas:5000/app:2'), '2');
  assert.equal(versionLabel(`localhost/app@${DIGEST}`), '@0123456789abcd…');
  assert.equal(versionLabel(`localhost/app:2@${DIGEST}`), '2@0123456789abcd…');
  assert.equal(versionLabel('nas:5000/app'), 'No tag');
});

const image = (name, updated) => ({ name, updated });
const names = (groups) => groups.map((g) => [g.name, g.versions.map((v) => v.name)]);

test('a repository\'s images are one group, the newest first; a single image keeps its full name', () => {
  const groups = groupImageVersions([
    image('docker.io/library/caddy:2', '2026-01-01T00:00:00.000Z'),
    image('localhost/app:a', '2026-01-02T00:00:00.000Z'),
    image('localhost/app:b', '2026-01-04T00:00:00.000Z'),
    image('localhost/app:c', '2026-01-03T00:00:00.000Z'),
  ]);
  assert.deepEqual(names(groups), [
    ['docker.io/library/caddy:2', ['docker.io/library/caddy:2']],
    ['localhost/app', ['localhost/app:b', 'localhost/app:c', 'localhost/app:a']],
  ]);
});

test('versions of one time are in the order of their names, the highest first; one without a time is last', () => {
  const at = '2026-01-01T00:00:00.000Z';
  const [group] = groupImageVersions([
    image('app:none', null), image('app:v9', at), image('app:v10', at), image('app:none2', null),
  ]);
  assert.deepEqual(group.versions.map((v) => v.name), ['app:v10', 'app:v9', 'app:none2', 'app:none']);
});

test('the same path on two registries, and a path under another, are repositories of their own', () => {
  const groups = groupImageVersions([
    image('nas:5000/app:1', null), image('nas:5001/app:1', null), image('localhost/app:1', null), image('localhost/app/web:1', null),
  ]);
  assert.deepEqual(groups.map((g) => g.repository), ['localhost/app', 'localhost/app/web', 'nas:5000/app', 'nas:5001/app']);
});

test('an image\'s users are named by kind', () => {
  const container = (name) => ({ kind: 'container', name });
  const runner = (name) => ({ kind: 'runner', name });
  assert.equal(imageUsersText([container('web')]), 'container web');
  assert.equal(imageUsersText([runner('nightly')]), 'runner nightly');
  assert.equal(imageUsersText([container('api'), container('web'), runner('web')]), 'containers api, web · runner web');
});

test('the versions in use are counted, or not told when one\'s use is not known', () => {
  const used = { usedBy: [{ kind: 'container', name: 'web' }] };
  assert.equal(countImagesInUse([used, { usedBy: [] }, used]), 2);
  assert.equal(countImagesInUse([{ usedBy: [] }]), 0);
  assert.equal(countImagesInUse([used, { usedBy: null }]), null);
});
