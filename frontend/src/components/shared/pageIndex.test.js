import { test } from 'node:test';
import assert from 'node:assert/strict';

import { groupAnchor } from './pageIndex.js';

test("a group's anchor is its title in lower case, words joined by a dash", () => {
  assert.equal(groupAnchor('Size'), 'size');
  assert.equal(groupAnchor('Disks and media'), 'disks-and-media');
  assert.equal(groupAnchor('Start-up and backups'), 'start-up-and-backups');
  assert.equal(groupAnchor('Sign-in (SSO)'), 'sign-in-sso');
});
