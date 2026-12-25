import { test } from 'node:test';
import assert from 'node:assert/strict';

import { validateContainerName } from './containerValidation.js';

const refused = (name) => {
  try {
    validateContainerName(name);
    return null;
  } catch (err) {
    return err.code;
  }
};

test('the manager takes the names containerd takes', () => {
  for (const name of ['a', 'web', 'my-app', 'my.app', 'my_app', 'a-b.c_d', 'a'.repeat(63)]) {
    assert.equal(refused(name), null, name);
  }
});

test('the manager refuses a name containerd would refuse, before anything is made', () => {
  for (const name of [undefined, null, 7, '', ' ', 'web-', 'web.', 'web_', '-web', 'a--b', 'a..b', 'a/b', 'a\\b', ' web', 'web ', 'a'.repeat(64)]) {
    assert.equal(refused(name), 'INVALID_CONTAINER_NAME', JSON.stringify(name));
  }
});
