import { test } from 'node:test';
import assert from 'node:assert/strict';

import { containerNameSchema, runnerNameSchema, vmNameSchema } from './validation.js';

const matches = (schema, name) => name.length <= schema.maxLength && new RegExp(schema.pattern).test(name);

/* containerd's identifiers: letters and digits, single `.`, `_` or `-` between them. */
const CONTAINERD_TAKES = ['a', 'web', 'Web2', 'my-app', 'my.app', 'my_app', 'a-b.c_d', '0day', 'a'.repeat(63)];
const CONTAINERD_REFUSES = ['', 'web-', 'web.', 'web_', '-web', '.web', '_web', 'a--b', 'a..b', 'a-.b', 'a_-b', 'a b', 'a/b', ' web', 'web ', 'wéb'];

test('a container name is one containerd takes', () => {
  for (const name of CONTAINERD_TAKES) assert.equal(matches(containerNameSchema, name), true, name);
  for (const name of CONTAINERD_REFUSES) assert.equal(matches(containerNameSchema, name), false, JSON.stringify(name));
  assert.equal(matches(containerNameSchema, 'a'.repeat(64)), false);
});

test('a runner name follows a container\'s, at most 40 characters', () => {
  assert.equal(matches(runnerNameSchema, 'pi-basic'), true);
  assert.equal(matches(runnerNameSchema, 'a'.repeat(40)), true);
  assert.equal(matches(runnerNameSchema, 'a'.repeat(41)), false);
  for (const name of ['pi-', 'pi--basic', 'pi.', '_pi']) assert.equal(matches(runnerNameSchema, name), false, name);
});

test('a VM name keeps its own rule, which a container no longer shares', () => {
  for (const name of ['dev', 'dev-', 'a--b', 'a_.b', 'a'.repeat(128)]) assert.equal(matches(vmNameSchema, name), true, name);
  for (const name of ['', '-dev', '.dev', 'a..b', 'a/b', 'a'.repeat(129)]) assert.equal(matches(vmNameSchema, name), false, JSON.stringify(name));
});
