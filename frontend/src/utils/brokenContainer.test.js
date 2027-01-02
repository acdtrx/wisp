import { test } from 'node:test';
import assert from 'node:assert/strict';

import { brokenShown, containerLine, isBroken, listedAs } from './brokenContainer.js';

const broken = { name: 'bad', type: 'container', state: 'broken', error: 'not valid JSON' };
const web = { name: 'web', state: 'running', image: 'docker.io/library/nginx:1.27' };

test('a broken container\'s row says its record is unreadable; any other\'s, its image', () => {
  assert.equal(containerLine(broken), 'Record unreadable');
  assert.match(containerLine(web), /nginx:1\.27$/);
});

test('a page is the broken container\'s only while the list says it is broken', () => {
  assert.deepEqual([broken, web, { ...web, state: 'stopped' }, null].map(isBroken), [true, false, false, false]);
});

test('the list tells a container gone, there and broken apart, and nothing before it is read', () => {
  assert.equal(listedAs(null, 'web'), undefined);
  assert.deepEqual(['web', 'bad', 'none'].map((name) => listedAs([web, broken], name)), ['there', 'broken', 'gone']);
  assert.equal(listedAs([{ ...web, state: 'stopped' }], 'web'), 'there');
});

test('a broken container that leaves the list keeps its page until it is known gone, and through a delete made from it', () => {
  const shown = (fields) => brokenShown({ item: null, last: broken, status: 'error', leaving: false, ...fields });
  assert.equal(shown({ item: broken, last: null }), broken);
  assert.equal(shown({ item: web }), null, 'repaired');
  assert.equal(shown({}), broken, 'its row gone, its record not read again yet');
  assert.equal(shown({ status: 'gone' }), null, 'deleted elsewhere');
  assert.equal(shown({ status: 'gone', leaving: true }), broken);
  assert.equal(shown({ last: null }), null, 'never shown as broken');
});
